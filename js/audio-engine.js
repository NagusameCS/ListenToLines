/**
 * Audio Engine
 * Renders a parsed score to audio using Web Audio API with SoundFont synthesis.
 * 
 * Supports: all 128 GM instruments, percussion (channel 10),
 * tempo changes, ornaments (trills, turns, mordents, tremolo),
 * arpeggiation, real-time playback with transport controls,
 * and WAV export.
 */

import { gmToSoundfontName, clamp, midiToNoteName } from './constants.js';

const SOUNDFONT_URL = 'https://gleitz.github.io/midi-js-soundfonts/MusyngKite';

export class AudioEngine {
    constructor() {
        this.ctx = null;
        this.instruments = {};  // program -> { player, buffers }
        this.playing = false;
        this.paused = false;
        this.scheduledNodes = [];
        this.startTime = 0;
        this.pauseTime = 0;
        this.score = null;
        this.currentBeat = 0;
        this.onProgress = null;
        this.onEnd = null;
        this.progressInterval = null;
        this.gainNode = null;
        this.volume = 0.8;
        this.playbackRate = 1.0;
    }

    async init() {
        if (!this.ctx) {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)();
            this.gainNode = this.ctx.createGain();
            this.gainNode.gain.value = this.volume;
            this.gainNode.connect(this.ctx.destination);
        }
        if (this.ctx.state === 'suspended') {
            await this.ctx.resume();
        }
    }

    setVolume(vol) {
        this.volume = clamp(vol, 0, 1);
        if (this.gainNode) {
            this.gainNode.gain.value = this.volume;
        }
    }

    setPlaybackRate(rate) {
        this.playbackRate = clamp(rate, 0.1, 4.0);
    }

    // ── Load instrument samples ──

    /**
     * Parse a SoundFont JS bundle into note name -> data URI map.
     * Format: MIDI.Soundfont.instrument_name = { "C4": "data:audio/mp3;base64,...", ... };
     */
    parseSoundfontJS(text) {
        // Extract the object literal between the first { and last }
        const start = text.indexOf('{', text.indexOf('='));
        const end = text.lastIndexOf('}');
        if (start === -1 || end === -1) return {};

        // The keys are quoted note names, values are quoted data URIs
        const entries = {};
        const re = /"([A-Gb#]+\d)"\s*:\s*"(data:audio\/mp3;base64,[^"]+)"/g;
        let m;
        while ((m = re.exec(text)) !== null) {
            entries[m[1]] = m[2];
        }
        return entries;
    }

    /**
     * Convert a base64 data URI to an AudioBuffer
     */
    async decodeDataURI(dataURI) {
        const base64 = dataURI.split(',')[1];
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return this.ctx.decodeAudioData(bytes.buffer);
    }

    /**
     * Map a note name string (e.g. "C4", "Db5") to MIDI number
     */
    noteNameToMidi(name) {
        const match = name.match(/^([A-G]b?)(-?\d+)$/);
        if (!match) return null;
        const noteMap = { 'C': 0, 'Db': 1, 'D': 2, 'Eb': 3, 'E': 4, 'F': 5,
                          'Gb': 6, 'G': 7, 'Ab': 8, 'A': 9, 'Bb': 10, 'B': 11 };
        const semitone = noteMap[match[1]];
        if (semitone === undefined) return null;
        const octave = parseInt(match[2]);
        return (octave + 1) * 12 + semitone;
    }

    async loadInstrument(program) {
        if (this.instruments[program]) return this.instruments[program];

        const name = gmToSoundfontName(program);
        const url = `${SOUNDFONT_URL}/${name}-mp3.js`;

        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const text = await response.text();
            const noteMap = this.parseSoundfontJS(text);

            const buffers = {};
            // Decode a practical subset of notes (every 3 semitones) to limit memory
            const noteEntries = Object.entries(noteMap);
            const decodePromises = [];

            for (const [noteName, dataURI] of noteEntries) {
                const midi = this.noteNameToMidi(noteName);
                if (midi === null || midi < 21 || midi > 108) continue;
                // Load every note for full coverage
                decodePromises.push(
                    this.decodeDataURI(dataURI)
                        .then(buf => { buffers[midi] = buf; })
                        .catch(() => { /* skip corrupted sample */ })
                );
            }

            await Promise.all(decodePromises);
            this.instruments[program] = { buffers, name };
            return this.instruments[program];
        } catch (e) {
            console.warn(`Failed to load instrument ${name}, trying individual samples:`, e);
            // Fallback: try loading a few individual mp3 files
            return this.loadInstrumentFallback(program, name);
        }
    }

    async loadInstrumentFallback(program, name) {
        const url = `${SOUNDFONT_URL}/${name}-mp3`;
        const buffers = {};
        const notesToLoad = [];
        for (let midi = 21; midi <= 108; midi += 3) {
            notesToLoad.push(midi);
        }

        await Promise.all(notesToLoad.map(async (midi) => {
            const noteName = midiToNoteName(midi);
            try {
                const response = await fetch(`${url}/${noteName}.mp3`);
                if (!response.ok) return;
                const arrayBuf = await response.arrayBuffer();
                buffers[midi] = await this.ctx.decodeAudioData(arrayBuf);
            } catch (e) { /* skip */ }
        }));

        const instrument = { buffers, name, useSynth: Object.keys(buffers).length === 0 };
        this.instruments[program] = instrument;
        return instrument;
    }

    async loadPercussion() {
        if (this.instruments['percussion']) return this.instruments['percussion'];

        const name = 'synth_drum';
        const url = `${SOUNDFONT_URL}/${name}-mp3.js`;

        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const text = await response.text();
            const noteMap = this.parseSoundfontJS(text);

            const buffers = {};
            for (const [noteName, dataURI] of Object.entries(noteMap)) {
                const midi = this.noteNameToMidi(noteName);
                if (midi === null) continue;
                try {
                    buffers[midi] = await this.decodeDataURI(dataURI);
                } catch (e) { /* skip */ }
            }

            this.instruments['percussion'] = { buffers, name, isDrum: true };
        } catch (e) {
            console.warn('Failed to load percussion bundle, using synth fallback');
            this.instruments['percussion'] = { buffers: {}, name: 'percussion', useSynth: true, isDrum: true };
        }

        return this.instruments['percussion'];
    }

    // ── Build tempo map: beat -> time in seconds ──

    buildTempoMap(score) {
        const tempos = score.tempos.length > 0
            ? [...score.tempos].sort((a, b) => a.beat - b.beat)
            : [{ beat: 0, bpm: 120 }];

        // Ensure we start at beat 0
        if (tempos[0].beat > 0) {
            tempos.unshift({ beat: 0, bpm: 120 });
        }

        return tempos;
    }

    beatToTime(beat, tempoMap) {
        let time = 0;
        let prevBeat = 0;
        let currentBPM = 120;

        for (const t of tempoMap) {
            if (t.beat >= beat) break;
            time += (t.beat - prevBeat) * (60 / (currentBPM * this.playbackRate));
            prevBeat = t.beat;
            currentBPM = t.bpm;
        }

        time += (beat - prevBeat) * (60 / (currentBPM * this.playbackRate));
        return time;
    }

    timeToBeat(time, tempoMap) {
        let elapsed = 0;
        let prevBeat = 0;
        let currentBPM = 120;

        for (const t of tempoMap) {
            const segDuration = (t.beat - prevBeat) * (60 / (currentBPM * this.playbackRate));
            if (elapsed + segDuration >= time) {
                return prevBeat + (time - elapsed) / (60 / (currentBPM * this.playbackRate));
            }
            elapsed += segDuration;
            prevBeat = t.beat;
            currentBPM = t.bpm;
        }

        return prevBeat + (time - elapsed) / (60 / (currentBPM * this.playbackRate));
    }

    // ── Play a single note ──

    playNote(instrument, midi, startTime, duration, velocity) {
        const vol = (velocity / 127) * 0.7;

        if (instrument.buffers[midi]) {
            // Use sample
            return this.playSample(instrument.buffers[midi], startTime, duration, vol);
        }

        // Find nearest sample
        let nearest = null;
        let nearestDist = Infinity;
        for (const [key, buf] of Object.entries(instrument.buffers)) {
            const dist = Math.abs(parseInt(key) - midi);
            if (dist < nearestDist) {
                nearestDist = dist;
                nearest = { key: parseInt(key), buf };
            }
        }

        if (nearest && nearestDist <= 12) {
            // Pitch-shift the nearest sample
            const semitones = midi - nearest.key;
            const rate = Math.pow(2, semitones / 12);
            return this.playSample(nearest.buf, startTime, duration, vol, rate);
        }

        // Fallback: oscillator synth
        if (instrument.isDrum) {
            return this.playPercussionSynth(midi, startTime, duration, vol);
        }
        return this.playOscillator(midi, startTime, duration, vol);
    }

    playSample(buffer, startTime, duration, volume, playbackRate = 1.0) {
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = playbackRate;

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(volume, startTime);

        // Fade out at end
        const fadeStart = startTime + Math.max(0, duration - 0.05);
        gain.gain.setValueAtTime(volume, fadeStart);
        gain.gain.linearRampToValueAtTime(0, startTime + duration + 0.02);

        source.connect(gain);
        gain.connect(this.gainNode);

        source.start(startTime);
        source.stop(startTime + duration + 0.1);

        this.scheduledNodes.push({ source, gain });
        return source;
    }

    playOscillator(midi, startTime, duration, volume) {
        const freq = 440 * Math.pow(2, (midi - 69) / 12);

        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, startTime);

        const gain = this.ctx.createGain();
        // ADSR-like envelope
        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(volume * 0.4, startTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(volume * 0.3, startTime + 0.1);

        const fadeStart = startTime + Math.max(0.1, duration - 0.05);
        gain.gain.setValueAtTime(volume * 0.3, fadeStart);
        gain.gain.linearRampToValueAtTime(0.001, startTime + duration);

        osc.connect(gain);
        gain.connect(this.gainNode);

        osc.start(startTime);
        osc.stop(startTime + duration + 0.05);

        this.scheduledNodes.push({ source: osc, gain });
        return osc;
    }

    playPercussionSynth(midi, startTime, duration, volume) {
        // Simple noise-based percussion
        const bufLen = Math.max(1, Math.ceil(this.ctx.sampleRate * Math.min(duration, 0.5)));
        const noiseBuffer = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < bufLen; i++) {
            data[i] = (Math.random() * 2 - 1) * 0.5;
        }

        const source = this.ctx.createBufferSource();
        source.buffer = noiseBuffer;

        // Filter for different percussion sounds
        const filter = this.ctx.createBiquadFilter();
        if (midi >= 35 && midi <= 36) {
            filter.type = 'lowpass';
            filter.frequency.value = 200;
        } else if (midi >= 38 && midi <= 40) {
            filter.type = 'bandpass';
            filter.frequency.value = 1000;
        } else {
            filter.type = 'highpass';
            filter.frequency.value = 4000;
        }

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(volume * 0.5, startTime);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + Math.min(duration, 0.3));

        source.connect(filter);
        filter.connect(gain);
        gain.connect(this.gainNode);

        source.start(startTime);
        source.stop(startTime + Math.min(duration, 0.5) + 0.05);

        this.scheduledNodes.push({ source, gain });
        return source;
    }

    // ── Ornament rendering ──

    renderOrnament(instrument, note, startTime, tempoMap) {
        const ornament = note.ornament;
        if (!ornament) return;

        const baseMidi = note.midi;
        const ornamentDur = 0.06 / this.playbackRate;
        const vol = note.velocity;

        if (ornament.includes('trill')) {
            // Alternate between note and note+2 (whole step) or note+1 (half step)
            const interval = 2;
            const totalDur = this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - startTime;
            let t = startTime;
            let toggle = false;
            while (t < startTime + totalDur) {
                const m = toggle ? baseMidi + interval : baseMidi;
                this.playNote(instrument, m, t, ornamentDur, vol);
                t += ornamentDur;
                toggle = !toggle;
            }
        } else if (ornament.includes('mordent')) {
            this.playNote(instrument, baseMidi, startTime, ornamentDur, vol);
            this.playNote(instrument, baseMidi - 1, startTime + ornamentDur, ornamentDur, vol);
            this.playNote(instrument, baseMidi, startTime + ornamentDur * 2,
                this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - startTime - ornamentDur * 2, vol);
        } else if (ornament.includes('inverted-mordent')) {
            this.playNote(instrument, baseMidi, startTime, ornamentDur, vol);
            this.playNote(instrument, baseMidi + 2, startTime + ornamentDur, ornamentDur, vol);
            this.playNote(instrument, baseMidi, startTime + ornamentDur * 2,
                this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - startTime - ornamentDur * 2, vol);
        } else if (ornament.includes('turn')) {
            const d = ornamentDur;
            this.playNote(instrument, baseMidi + 2, startTime, d, vol);
            this.playNote(instrument, baseMidi, startTime + d, d, vol);
            this.playNote(instrument, baseMidi - 1, startTime + d * 2, d, vol);
            this.playNote(instrument, baseMidi, startTime + d * 3,
                this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - startTime - d * 3, vol);
        } else if (ornament.includes('inverted-turn')) {
            const d = ornamentDur;
            this.playNote(instrument, baseMidi - 1, startTime, d, vol);
            this.playNote(instrument, baseMidi, startTime + d, d, vol);
            this.playNote(instrument, baseMidi + 2, startTime + d * 2, d, vol);
            this.playNote(instrument, baseMidi, startTime + d * 3,
                this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - startTime - d * 3, vol);
        } else if (ornament.includes('tremolo')) {
            const totalDur = this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - startTime;
            let t = startTime;
            while (t < startTime + totalDur) {
                this.playNote(instrument, baseMidi, t, ornamentDur * 0.8, vol);
                t += ornamentDur;
            }
        }
    }

    // ── Playback ──

    async play(score, fromBeat = 0) {
        await this.init();
        this.stop();

        this.score = score;
        this.playing = true;
        this.paused = false;

        const tempoMap = this.buildTempoMap(score);
        const offsetTime = this.beatToTime(fromBeat, tempoMap);

        // Determine which instruments to load
        const programsNeeded = new Set();
        let needPercussion = false;

        for (const part of score.parts) {
            if (part.isDrum) {
                needPercussion = true;
            } else {
                programsNeeded.add(part.program);
            }
        }

        // Load all needed instruments
        const loadPromises = [];
        for (const prog of programsNeeded) {
            loadPromises.push(this.loadInstrument(prog));
        }
        if (needPercussion) {
            loadPromises.push(this.loadPercussion());
        }
        await Promise.all(loadPromises);

        // Schedule all notes
        this.startTime = this.ctx.currentTime - offsetTime;

        for (const part of score.parts) {
            const instrument = part.isDrum
                ? this.instruments['percussion']
                : this.instruments[part.program];

            if (!instrument) continue;

            for (const note of part.notes) {
                if (note.startBeat < fromBeat) continue;

                const noteStartTime = this.startTime + this.beatToTime(note.startBeat, tempoMap);
                const noteDuration = this.beatToTime(note.startBeat + note.durationBeats, tempoMap)
                    - this.beatToTime(note.startBeat, tempoMap);

                if (noteStartTime < this.ctx.currentTime - 0.1) continue;

                if (note.ornament && !note.ornament.includes('arpeggiate') && !note.ornament.includes('glissando')) {
                    this.renderOrnament(instrument, note, noteStartTime, tempoMap);
                } else {
                    this.playNote(instrument, note.midi, noteStartTime, Math.max(0.05, noteDuration), note.velocity);
                }
            }
        }

        // Total duration
        const totalTime = this.beatToTime(score.totalDurationBeats, tempoMap);

        // Progress tracking
        this.progressInterval = setInterval(() => {
            if (!this.playing || this.paused) return;

            const elapsed = this.ctx.currentTime - this.startTime;
            this.currentBeat = this.timeToBeat(elapsed, tempoMap);

            // Periodically prune finished audio nodes to free memory
            if (this.scheduledNodes.length > 500) {
                this.scheduledNodes = this.scheduledNodes.filter(node => {
                    try {
                        // BufferSource nodes that have ended enter 'finished' state
                        if (node.source && node.source.playbackState === 3) return false;
                    } catch (e) { /* ignore */ }
                    return true;
                });
            }

            if (this.onProgress) {
                this.onProgress(this.currentBeat, score.totalDurationBeats, elapsed, totalTime);
            }

            if (elapsed >= totalTime + 1) {
                this.stop();
                if (this.onEnd) this.onEnd();
            }
        }, 50);
    }

    pause() {
        if (!this.playing || this.paused) return;
        this.paused = true;
        this.pauseTime = this.ctx.currentTime;
        this.ctx.suspend();
    }

    resume() {
        if (!this.paused) return;
        this.paused = false;
        this.ctx.resume();
    }

    stop() {
        this.playing = false;
        this.paused = false;

        if (this.progressInterval) {
            clearInterval(this.progressInterval);
            this.progressInterval = null;
        }

        // Stop all scheduled nodes
        for (const node of this.scheduledNodes) {
            try {
                if (node.source && node.source.stop) node.source.stop(0);
            } catch (e) { /* already stopped */ }
        }
        this.scheduledNodes = [];
    }

    seekTo(beat) {
        if (!this.score) return;
        const wasPlaying = this.playing && !this.paused;
        this.stop();
        if (wasPlaying) {
            this.play(this.score, beat);
        }
    }

    // ── WAV export ──

    async exportWAV(score) {
        const tempoMap = this.buildTempoMap(score);
        const totalTime = this.beatToTime(score.totalDurationBeats, tempoMap);
        const sampleRate = 44100;
        const offlineCtx = new OfflineAudioContext(2, Math.ceil((totalTime + 2) * sampleRate), sampleRate);

        // Save and restore context
        const origCtx = this.ctx;
        const origGain = this.gainNode;
        this.ctx = offlineCtx;
        this.gainNode = offlineCtx.createGain();
        this.gainNode.gain.value = this.volume;
        this.gainNode.connect(offlineCtx.destination);

        // Clear scheduled nodes
        const origNodes = this.scheduledNodes;
        this.scheduledNodes = [];

        // Re-load instruments in offline context
        const origInstruments = this.instruments;
        this.instruments = {};

        const programsNeeded = new Set();
        let needPercussion = false;
        for (const part of score.parts) {
            if (part.isDrum) needPercussion = true;
            else programsNeeded.add(part.program);
        }
        for (const prog of programsNeeded) await this.loadInstrument(prog);
        if (needPercussion) await this.loadPercussion();

        // Schedule all notes at time 0
        this.startTime = 0;
        for (const part of score.parts) {
            const instrument = part.isDrum
                ? this.instruments['percussion']
                : this.instruments[part.program];
            if (!instrument) continue;

            for (const note of part.notes) {
                const t = this.beatToTime(note.startBeat, tempoMap);
                const dur = this.beatToTime(note.startBeat + note.durationBeats, tempoMap) - t;

                if (note.ornament) {
                    this.renderOrnament(instrument, note, t, tempoMap);
                } else {
                    this.playNote(instrument, note.midi, t, Math.max(0.05, dur), note.velocity);
                }
            }
        }

        const rendered = await offlineCtx.startRendering();

        // Restore
        this.ctx = origCtx;
        this.gainNode = origGain;
        this.instruments = origInstruments;
        this.scheduledNodes = origNodes;

        return audioBufferToWav(rendered);
    }
}

// ── WAV encoding ──

function audioBufferToWav(buffer) {
    const numChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const format = 1; // PCM
    const bitDepth = 16;
    const bytesPerSample = bitDepth / 8;
    const blockAlign = numChannels * bytesPerSample;
    const numSamples = buffer.length;
    const dataSize = numSamples * blockAlign;
    const headerSize = 44;

    const wav = new ArrayBuffer(headerSize + dataSize);
    const view = new DataView(wav);

    // RIFF header
    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeString(view, 8, 'WAVE');

    // fmt chunk
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);

    // data chunk
    writeString(view, 36, 'data');
    view.setUint32(40, dataSize, true);

    // Interleave channels
    const channels = [];
    for (let ch = 0; ch < numChannels; ch++) {
        channels.push(buffer.getChannelData(ch));
    }

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
        for (let ch = 0; ch < numChannels; ch++) {
            const sample = Math.max(-1, Math.min(1, channels[ch][i]));
            const val = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
            view.setInt16(offset, val, true);
            offset += 2;
        }
    }

    return new Blob([wav], { type: 'audio/wav' });
}

function writeString(view, offset, string) {
    for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
    }
}
