/**
 * MIDI File Parser
 * Parses Standard MIDI Files (.mid, .midi) into the same normalized
 * intermediate representation used by the MusicXML parser.
 * 
 * Supports: Format 0, 1, and 2 MIDI files, all channel messages,
 * tempo changes, time signatures, key signatures, program changes,
 * pitch bend, control changes, and SysEx messages.
 */

import { clamp, midiToNoteName, GM_INSTRUMENTS } from './constants.js';

export function parseMIDI(arrayBuffer) {
    const data = new DataView(arrayBuffer);
    let offset = 0;

    // ── Read header chunk ──
    const headerTag = readString(data, offset, 4);
    if (headerTag !== 'MThd') throw new Error('Not a valid MIDI file');
    offset += 4;

    const headerLength = data.getUint32(offset);
    offset += 4;

    const format = data.getUint16(offset); offset += 2;
    const numTracks = data.getUint16(offset); offset += 2;
    const timeDivision = data.getUint16(offset); offset += 2;

    offset = 8 + 4 + headerLength;  // skip any extra header bytes

    const isTPQN = (timeDivision & 0x8000) === 0;
    const ticksPerQuarter = isTPQN ? timeDivision : 480;  // SMPTE not commonly used

    // ── Parse all tracks ──
    const tracks = [];
    for (let t = 0; t < numTracks; t++) {
        if (offset >= data.byteLength) break;
        const trackTag = readString(data, offset, 4);
        if (trackTag !== 'MTrk') {
            // Skip unknown chunk
            offset += 4;
            const chunkLen = data.getUint32(offset);
            offset += 4 + chunkLen;
            continue;
        }
        offset += 4;
        const trackLength = data.getUint32(offset);
        offset += 4;

        const trackEnd = offset + trackLength;
        const events = parseTrack(data, offset, trackEnd);
        tracks.push(events);
        offset = trackEnd;
    }

    // ── Build score ──
    return buildScore(tracks, ticksPerQuarter, format);
}

// ── Track parsing ──

function parseTrack(data, offset, end) {
    const events = [];
    let runningStatus = 0;
    let tick = 0;

    while (offset < end) {
        // Read delta time (variable-length quantity)
        const [delta, deltaBytes] = readVLQ(data, offset);
        offset += deltaBytes;
        tick += delta;

        if (offset >= end) break;

        let statusByte = data.getUint8(offset);

        // Handle running status
        if (statusByte < 0x80) {
            statusByte = runningStatus;
        } else {
            offset++;
            if (statusByte >= 0x80 && statusByte < 0xF0) {
                runningStatus = statusByte;
            }
        }

        const type = statusByte & 0xF0;
        const channel = statusByte & 0x0F;

        if (statusByte === 0xFF) {
            // Meta event
            const metaType = data.getUint8(offset); offset++;
            const [metaLen, metaLenBytes] = readVLQ(data, offset);
            offset += metaLenBytes;

            const metaData = new Uint8Array(data.buffer, offset, Math.min(metaLen, end - offset));
            offset += metaLen;

            events.push({ tick, type: 'meta', metaType, data: metaData });
        } else if (statusByte === 0xF0 || statusByte === 0xF7) {
            // SysEx
            const [sysLen, sysLenBytes] = readVLQ(data, offset);
            offset += sysLenBytes + sysLen;
        } else if (type === 0x90) {
            // Note On
            const note = data.getUint8(offset); offset++;
            const velocity = data.getUint8(offset); offset++;
            if (velocity === 0) {
                events.push({ tick, type: 'noteOff', channel, note, velocity: 64 });
            } else {
                events.push({ tick, type: 'noteOn', channel, note, velocity });
            }
        } else if (type === 0x80) {
            // Note Off
            const note = data.getUint8(offset); offset++;
            const velocity = data.getUint8(offset); offset++;
            events.push({ tick, type: 'noteOff', channel, note, velocity });
        } else if (type === 0xA0) {
            // Aftertouch
            offset += 2;
        } else if (type === 0xB0) {
            // Control Change
            const controller = data.getUint8(offset); offset++;
            const value = data.getUint8(offset); offset++;
            events.push({ tick, type: 'controlChange', channel, controller, value });
        } else if (type === 0xC0) {
            // Program Change
            const program = data.getUint8(offset); offset++;
            events.push({ tick, type: 'programChange', channel, program });
        } else if (type === 0xD0) {
            // Channel Pressure
            offset += 1;
        } else if (type === 0xE0) {
            // Pitch Bend
            const lsb = data.getUint8(offset); offset++;
            const msb = data.getUint8(offset); offset++;
            events.push({ tick, type: 'pitchBend', channel, value: (msb << 7) | lsb });
        } else {
            // Unknown, try to skip
            if (type >= 0x80) {
                // Most channel messages are 2 data bytes, some are 1
                if (type === 0xC0 || type === 0xD0) {
                    offset += 1;
                } else {
                    offset += 2;
                }
            }
        }
    }

    return events;
}

// ── Build score from tracks ──

function buildScore(tracks, ticksPerQuarter, format) {
    const score = {
        title: 'MIDI File',
        composer: '',
        parts: [],
        tempos: [],
        timeSignatures: [],
        keySignatures: [],
        totalDurationBeats: 0
    };

    // Merge all events by absolute tick for tempo mapping
    const allEvents = [];
    for (let t = 0; t < tracks.length; t++) {
        for (const e of tracks[t]) {
            allEvents.push({ ...e, track: t });
        }
    }
    allEvents.sort((a, b) => a.tick - b.tick || a.track - b.track);

    // Extract tempo and meta events
    let title = '';
    const tempoMap = [{ tick: 0, bpm: 120 }];

    for (const e of allEvents) {
        if (e.type === 'meta') {
            if (e.metaType === 0x51) {
                // Tempo
                const usPerBeat = (e.data[0] << 16) | (e.data[1] << 8) | e.data[2];
                const bpm = 60000000 / usPerBeat;
                tempoMap.push({ tick: e.tick, bpm });
            } else if (e.metaType === 0x58) {
                // Time Signature
                const num = e.data[0];
                const den = Math.pow(2, e.data[1]);
                score.timeSignatures.push({
                    beat: tickToBeat(e.tick, ticksPerQuarter),
                    numerator: num,
                    denominator: den
                });
            } else if (e.metaType === 0x59) {
                // Key Signature
                const sf = e.data[0] > 127 ? e.data[0] - 256 : e.data[0];
                const mode = e.data[1] === 0 ? 'major' : 'minor';
                score.keySignatures.push({
                    beat: tickToBeat(e.tick, ticksPerQuarter),
                    fifths: sf,
                    mode
                });
            } else if (e.metaType === 0x03 || e.metaType === 0x01) {
                // Track name or text
                const text = new TextDecoder().decode(e.data);
                if (!title && text.length > 0) title = text;
            }
        }
    }

    if (title) score.title = title;

    // Build tempo beat mapping
    for (const t of tempoMap) {
        score.tempos.push({
            beat: tickToBeat(t.tick, ticksPerQuarter),
            bpm: t.bpm
        });
    }

    // Group note events by channel
    const channelEvents = {};
    const channelPrograms = {};
    const channelNames = {};

    for (const e of allEvents) {
        if (e.type === 'noteOn' || e.type === 'noteOff') {
            if (!channelEvents[e.channel]) channelEvents[e.channel] = [];
            channelEvents[e.channel].push(e);
        } else if (e.type === 'programChange') {
            channelPrograms[e.channel] = e.program;
        } else if (e.type === 'meta' && e.metaType === 0x04) {
            // Instrument name
            channelNames[e.track] = new TextDecoder().decode(e.data);
        }
    }

    // Build parts from channels
    for (const [channelStr, events] of Object.entries(channelEvents)) {
        const channel = parseInt(channelStr);
        const program = channelPrograms[channel] || 0;
        const isDrum = channel === 9;

        const part = {
            name: channelNames[channel] || GM_INSTRUMENTS[program] || `Channel ${channel + 1}`,
            program: isDrum ? 0 : program,
            channel,
            isDrum,
            notes: []
        };

        // Match note-on with note-off
        const activeNotes = {};  // midi -> { tick, velocity }

        for (const e of events) {
            if (e.type === 'noteOn') {
                const key = e.note;
                activeNotes[key] = { tick: e.tick, velocity: e.velocity };
            } else if (e.type === 'noteOff') {
                const key = e.note;
                if (activeNotes[key]) {
                    const startTick = activeNotes[key].tick;
                    const durTicks = e.tick - startTick;
                    const startBeat = tickToBeat(startTick, ticksPerQuarter);
                    const durationBeats = Math.max(0.0625, durTicks / ticksPerQuarter);

                    part.notes.push({
                        midi: e.note,
                        startBeat,
                        durationBeats,
                        rawDuration: durationBeats,
                        velocity: activeNotes[key].velocity,
                        voice: 1,
                        staff: 1,
                        isGrace: false,
                        ornament: null,
                        isDrum
                    });

                    const end = startBeat + durationBeats;
                    if (end > score.totalDurationBeats) score.totalDurationBeats = end;

                    delete activeNotes[key];
                }
            }
        }

        if (part.notes.length > 0) {
            score.parts.push(part);
        }
    }

    return score;
}

// ── Helpers ──

function tickToBeat(tick, ticksPerQuarter) {
    return tick / ticksPerQuarter;
}

function readString(dataView, offset, length) {
    let str = '';
    for (let i = 0; i < length; i++) {
        str += String.fromCharCode(dataView.getUint8(offset + i));
    }
    return str;
}

function readVLQ(dataView, offset) {
    let value = 0;
    let bytes = 0;
    let b;
    do {
        if (offset + bytes >= dataView.byteLength) break;
        b = dataView.getUint8(offset + bytes);
        value = (value << 7) | (b & 0x7F);
        bytes++;
    } while (b & 0x80);
    return [value, bytes];
}
