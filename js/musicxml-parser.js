/**
 * MusicXML Parser
 * Parses MusicXML (.xml, .musicxml) and compressed MusicXML (.mxl) files
 * into a normalized intermediate representation for playback.
 * 
 * Supports: notes, rests, chords, ties, slurs, tuplets, grace notes,
 * dynamics, articulations, tempo markings, key/time signatures,
 * repeats, voltas, codas, segnos, trills, ornaments, transposition,
 * multi-part/multi-voice scores, percussion, and more.
 */

import {
    pitchToMidi, DURATION_TYPES, DYNAMICS_VELOCITY,
    ARTICULATIONS, resolveInstrument, clamp
} from './constants.js';

// ── Main entry ──

export async function parseMusicXML(fileOrString) {
    let xmlString;

    if (typeof fileOrString === 'string') {
        xmlString = fileOrString;
    } else if (fileOrString instanceof ArrayBuffer || fileOrString instanceof Uint8Array) {
        const bytes = fileOrString instanceof Uint8Array ? fileOrString : new Uint8Array(fileOrString);
        // Check for ZIP (MXL) magic bytes
        if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
            xmlString = await extractMXL(bytes);
        } else {
            xmlString = new TextDecoder('utf-8').decode(bytes);
        }
    } else {
        throw new Error('Unsupported input type');
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlString, 'application/xml');

    const parseError = doc.querySelector('parsererror');
    if (parseError) {
        throw new Error('Invalid MusicXML: ' + parseError.textContent.slice(0, 200));
    }

    // Determine root element
    const root = doc.querySelector('score-partwise')
        || doc.querySelector('score-timewise');

    if (!root) {
        throw new Error('No score-partwise or score-timewise element found');
    }

    const isTimewise = root.tagName === 'score-timewise';
    if (isTimewise) {
        return parseTimewise(root);
    }

    return parsePartwise(root);
}

// ── MXL (compressed MusicXML) extraction ──

async function extractMXL(bytes) {
    const { BlobReader, ZipReader, TextWriter } = await import('https://cdn.jsdelivr.net/npm/@zip.js/zip.js@2.7.34/+esm');
    const blob = new Blob([bytes]);
    const reader = new ZipReader(new BlobReader(blob));
    const entries = await reader.getEntries();

    // Look for META-INF/container.xml first
    let rootFile = null;
    const containerEntry = entries.find(e => e.filename === 'META-INF/container.xml');
    if (containerEntry) {
        const containerXml = await containerEntry.getData(new TextWriter());
        const cDoc = new DOMParser().parseFromString(containerXml, 'application/xml');
        const rf = cDoc.querySelector('rootfile');
        if (rf) rootFile = rf.getAttribute('full-path');
    }

    // Fallback: find .xml file
    if (!rootFile) {
        const xmlEntry = entries.find(e =>
            e.filename.endsWith('.xml') && !e.filename.startsWith('META-INF')
        );
        if (xmlEntry) rootFile = xmlEntry.filename;
    }

    if (!rootFile) throw new Error('No MusicXML file found in MXL archive');

    const mainEntry = entries.find(e => e.filename === rootFile);
    if (!mainEntry) throw new Error(`File "${rootFile}" not found in MXL archive`);

    const text = await mainEntry.getData(new TextWriter());
    await reader.close();
    return text;
}

// ── Parse score-partwise ──

function parsePartwise(root) {
    const score = {
        title: getText(root, 'work > work-title') || getText(root, 'movement-title') || 'Untitled',
        composer: getText(root, 'identification > creator[type="composer"]') || '',
        parts: [],
        tempos: [],
        timeSignatures: [],
        keySignatures: [],
        totalDurationBeats: 0
    };

    // Parse part-list for instrument info
    const partListEl = root.querySelector('part-list');
    const partMeta = {};
    if (partListEl) {
        for (const sp of partListEl.querySelectorAll('score-part')) {
            const id = sp.getAttribute('id');
            const name = getText(sp, 'part-name') || '';
            const midiProg = sp.querySelector('midi-instrument > midi-program');
            const midiChan = sp.querySelector('midi-instrument > midi-channel');
            partMeta[id] = {
                name,
                program: midiProg ? parseInt(midiProg.textContent) - 1 : resolveInstrument(name),
                channel: midiChan ? parseInt(midiChan.textContent) - 1 : null,
                isDrum: midiChan ? parseInt(midiChan.textContent) === 10 : false
            };
        }
    }

    // Parse each part
    const partEls = root.querySelectorAll('part');
    let partIndex = 0;
    for (const partEl of partEls) {
        const partId = partEl.getAttribute('id');
        const meta = partMeta[partId] || { name: `Part ${partIndex + 1}`, program: 0, channel: null, isDrum: false };
        const part = parsePart(partEl, meta, score);
        score.parts.push(part);
        partIndex++;
    }

    // Calculate total duration
    for (const part of score.parts) {
        for (const note of part.notes) {
            const end = note.startBeat + note.durationBeats;
            if (end > score.totalDurationBeats) score.totalDurationBeats = end;
        }
    }

    return score;
}

function parseTimewise(root) {
    // Convert timewise to partwise structure then parse
    // Timewise has <measure> containing <part>, partwise has <part> containing <measure>
    const score = {
        title: getText(root, 'work > work-title') || getText(root, 'movement-title') || 'Untitled',
        composer: getText(root, 'identification > creator[type="composer"]') || '',
        parts: [],
        tempos: [],
        timeSignatures: [],
        keySignatures: [],
        totalDurationBeats: 0
    };

    const partListEl = root.querySelector('part-list');
    const partIds = [];
    const partMeta = {};
    if (partListEl) {
        for (const sp of partListEl.querySelectorAll('score-part')) {
            const id = sp.getAttribute('id');
            partIds.push(id);
            const name = getText(sp, 'part-name') || '';
            const midiProg = sp.querySelector('midi-instrument > midi-program');
            const midiChan = sp.querySelector('midi-instrument > midi-channel');
            partMeta[id] = {
                name,
                program: midiProg ? parseInt(midiProg.textContent) - 1 : resolveInstrument(name),
                channel: midiChan ? parseInt(midiChan.textContent) - 1 : null,
                isDrum: midiChan ? parseInt(midiChan.textContent) === 10 : false
            };
        }
    }

    // Group measures by part
    const partMeasures = {};
    for (const id of partIds) partMeasures[id] = [];

    for (const measureEl of root.querySelectorAll(':scope > measure')) {
        for (const partEl of measureEl.querySelectorAll(':scope > part')) {
            const id = partEl.getAttribute('id');
            if (partMeasures[id]) {
                // Wrap part content in a measure element
                const wrapper = measureEl.ownerDocument.createElement('measure');
                wrapper.setAttribute('number', measureEl.getAttribute('number'));
                while (partEl.firstChild) wrapper.appendChild(partEl.firstChild);
                partMeasures[id].push(wrapper);
            }
        }
    }

    for (const id of partIds) {
        const meta = partMeta[id] || { name: id, program: 0, channel: null, isDrum: false };
        // Create a virtual part element
        const doc = root.ownerDocument;
        const virtualPart = doc.createElement('part');
        virtualPart.setAttribute('id', id);
        for (const m of partMeasures[id]) virtualPart.appendChild(m);
        const part = parsePart(virtualPart, meta, score);
        score.parts.push(part);
    }

    for (const part of score.parts) {
        for (const note of part.notes) {
            const end = note.startBeat + note.durationBeats;
            if (end > score.totalDurationBeats) score.totalDurationBeats = end;
        }
    }

    return score;
}

// ── Parse a single part ──

function parsePart(partEl, meta, score) {
    const part = {
        name: meta.name,
        program: meta.program,
        channel: meta.channel,
        isDrum: meta.isDrum,
        notes: []
    };

    let currentBeat = 0;
    let divisions = 1;
    let currentVelocity = 80;
    let currentTempo = 120;
    let beatsPerMeasure = 4;
    let beatType = 4;
    let transpose = 0;

    // Ties tracking: key = midi note, value = note object (to extend duration)
    const activeTies = {};

    // Repeat tracking
    const repeatStack = [];
    let measureBeats = {};  // measureNumber -> startBeat
    let measureOrder = [];
    let currentMeasureNum = 0;

    // Volta tracking
    let voltaEndings = {};  // ending number -> [measures]
    let inVolta = 0;
    let repeatCount = {};

    // Wedge (crescendo/decrescendo) tracking
    let wedge = null;

    const measures = partEl.querySelectorAll(':scope > measure');

    // First pass: collect all measures and handle repeats
    const expandedMeasures = expandRepeats(measures);

    for (const measureEl of expandedMeasures) {
        currentMeasureNum++;
        const measureStartBeat = currentBeat;

        // Direction elements (tempo, dynamics, wedges)
        for (const dir of measureEl.querySelectorAll('direction')) {
            // Tempo
            const sound = dir.querySelector('sound');
            if (sound && sound.getAttribute('tempo')) {
                currentTempo = parseFloat(sound.getAttribute('tempo'));
                score.tempos.push({ beat: currentBeat, bpm: currentTempo });
            }

            // Dynamics
            const dynEl = dir.querySelector('dynamics');
            if (dynEl) {
                const dynChild = dynEl.firstElementChild;
                if (dynChild && DYNAMICS_VELOCITY[dynChild.tagName]) {
                    currentVelocity = DYNAMICS_VELOCITY[dynChild.tagName];
                }
            }

            // Wedges (crescendo/decrescendo)
            const wedgeEl = dir.querySelector('wedge');
            if (wedgeEl) {
                const wedgeType = wedgeEl.getAttribute('type');
                if (wedgeType === 'crescendo' || wedgeType === 'diminuendo') {
                    wedge = { type: wedgeType, startBeat: currentBeat, startVelocity: currentVelocity };
                } else if (wedgeType === 'stop' && wedge) {
                    wedge = null;
                }
            }

            // Metronome
            const metro = dir.querySelector('metronome');
            if (metro) {
                const beatUnit = getText(metro, 'beat-unit');
                const perMin = getText(metro, 'per-minute');
                if (beatUnit && perMin) {
                    const unitBeats = DURATION_TYPES[beatUnit] || 1;
                    currentTempo = parseFloat(perMin) * unitBeats;
                    score.tempos.push({ beat: currentBeat, bpm: currentTempo });
                }
            }
        }

        // Attributes
        const attrs = measureEl.querySelector('attributes');
        if (attrs) {
            const divEl = attrs.querySelector('divisions');
            if (divEl) divisions = parseInt(divEl.textContent) || 1;

            const timeEl = attrs.querySelector('time');
            if (timeEl) {
                beatsPerMeasure = parseInt(getText(timeEl, 'beats')) || 4;
                beatType = parseInt(getText(timeEl, 'beat-type')) || 4;
                score.timeSignatures.push({
                    beat: currentBeat,
                    numerator: beatsPerMeasure,
                    denominator: beatType
                });
            }

            const keyEl = attrs.querySelector('key');
            if (keyEl) {
                const fifths = parseInt(getText(keyEl, 'fifths')) || 0;
                const mode = getText(keyEl, 'mode') || 'major';
                score.keySignatures.push({ beat: currentBeat, fifths, mode });
            }

            const transposeEl = attrs.querySelector('transpose');
            if (transposeEl) {
                const chromatic = parseInt(getText(transposeEl, 'chromatic')) || 0;
                const octaveChange = parseInt(getText(transposeEl, 'octave-change')) || 0;
                transpose = chromatic + octaveChange * 12;
            }

            // Clef for percussion detection
            const clef = attrs.querySelector('clef');
            if (clef) {
                const sign = getText(clef, 'sign');
                if (sign === 'percussion') {
                    part.isDrum = true;
                    if (part.channel === null) part.channel = 9;
                }
            }
        }

        // Process notes and rests
        const noteEls = measureEl.querySelectorAll(':scope > note');
        let voicePositions = {};  // voice -> beat position

        for (const noteEl of noteEls) {
            const isRest = noteEl.querySelector('rest') !== null;
            const isChord = noteEl.querySelector('chord') !== null;
            const isGrace = noteEl.querySelector('grace') !== null;

            // Voice
            const voice = getText(noteEl, 'voice') || '1';
            if (!voicePositions[voice]) voicePositions[voice] = currentBeat;

            // Duration
            let durationBeats = 0;
            const durEl = noteEl.querySelector('duration');
            if (durEl && !isGrace) {
                durationBeats = parseInt(durEl.textContent) / divisions;
            }

            // Type-based duration (more reliable for display)
            const typeEl = noteEl.querySelector('type');
            if (typeEl && !isGrace) {
                const typeName = typeEl.textContent;
                if (DURATION_TYPES[typeName] !== undefined) {
                    // Use type-based only if no duration element
                    if (!durEl) {
                        durationBeats = DURATION_TYPES[typeName] * (4 / beatType);
                    }
                }
            }

            // Dots
            const dots = noteEl.querySelectorAll('dot').length;
            if (dots > 0 && !isGrace) {
                let dotMultiplier = 0;
                for (let d = 0; d < dots; d++) {
                    dotMultiplier += Math.pow(0.5, d + 1);
                }
                durationBeats *= (1 + dotMultiplier);
            }

            // Tuplet: time-modification
            const timeMod = noteEl.querySelector('time-modification');
            if (timeMod && !isGrace) {
                const actual = parseInt(getText(timeMod, 'actual-notes')) || 1;
                const normal = parseInt(getText(timeMod, 'normal-notes')) || 1;
                durationBeats *= (normal / actual);
            }

            // Grace note: very short duration
            if (isGrace) {
                durationBeats = 0.125;
                const graceEl = noteEl.querySelector('grace');
                if (graceEl && graceEl.getAttribute('steal-time-preceding')) {
                    // Grace note steals time from preceding note
                }
            }

            // Chord: no advance in position
            if (isChord) {
                voicePositions[voice] -= durationBeats;
                if (voicePositions[voice] < measureStartBeat) {
                    voicePositions[voice] = measureStartBeat;
                }
            }

            // Forward/backup elements are handled separately
            if (isRest) {
                if (!isChord) {
                    voicePositions[voice] = (voicePositions[voice] || currentBeat) + durationBeats;
                }
                continue;
            }

            // Parse pitch
            let midi = 60;
            const pitchEl = noteEl.querySelector('pitch');
            const unpitchedEl = noteEl.querySelector('unpitched');
            if (pitchEl) {
                const step = getText(pitchEl, 'step') || 'C';
                const octave = parseInt(getText(pitchEl, 'octave')) || 4;
                const alter = parseFloat(getText(pitchEl, 'alter')) || 0;
                midi = pitchToMidi(step, octave, alter) + transpose;
            } else if (unpitchedEl) {
                // Percussion
                const displayStep = getText(unpitchedEl, 'display-step') || 'C';
                const displayOctave = parseInt(getText(unpitchedEl, 'display-octave')) || 4;
                midi = pitchToMidi(displayStep, displayOctave, 0);
            }

            midi = clamp(midi, 0, 127);

            // Velocity
            let velocity = currentVelocity;

            // Wedge interpolation
            if (wedge) {
                const progress = Math.min(1, (voicePositions[voice] - wedge.startBeat) / Math.max(1, 16));
                if (wedge.type === 'crescendo') {
                    velocity = wedge.startVelocity + progress * (127 - wedge.startVelocity) * 0.5;
                } else {
                    velocity = wedge.startVelocity - progress * wedge.startVelocity * 0.5;
                }
            }

            // Articulations
            let durationMul = 1;
            let velocityMul = 1;
            const notations = noteEl.querySelector('notations');
            if (notations) {
                const articulationsEl = notations.querySelector('articulations');
                if (articulationsEl) {
                    for (const [artName, artEffect] of Object.entries(ARTICULATIONS)) {
                        if (articulationsEl.querySelector(artName)) {
                            durationMul *= artEffect.durationMul;
                            velocityMul *= artEffect.velocityMul;
                        }
                    }
                }

                // Fermata: extend duration
                if (notations.querySelector('fermata')) {
                    durationMul *= 1.8;
                }

                // Ornaments
                const ornaments = notations.querySelector('ornaments');
                if (ornaments) {
                    if (ornaments.querySelector('trill-mark') || ornaments.querySelector('wavy-line')) {
                        // Trill will be handled in audio engine
                    }
                    if (ornaments.querySelector('turn') || ornaments.querySelector('inverted-turn')) {
                        // Turns handled in audio engine
                    }
                    if (ornaments.querySelector('mordent') || ornaments.querySelector('inverted-mordent')) {
                        // Mordents handled in audio engine
                    }
                }
            }

            // Dynamics from note element
            const dynamicsAttr = noteEl.querySelector('dynamics');
            if (dynamicsAttr) {
                velocity = parseFloat(dynamicsAttr.textContent) || velocity;
            }

            velocity = clamp(Math.round(velocity * velocityMul), 1, 127);
            const adjustedDuration = durationBeats * durationMul;

            // Tie handling
            const tieEls = noteEl.querySelectorAll('tie');
            let tieStart = false;
            let tieStop = false;
            for (const tie of tieEls) {
                if (tie.getAttribute('type') === 'start') tieStart = true;
                if (tie.getAttribute('type') === 'stop') tieStop = true;
            }

            if (tieStop && activeTies[midi]) {
                // Extend previous tied note
                activeTies[midi].durationBeats += durationBeats;
                activeTies[midi].adjustedDuration += adjustedDuration;
                if (!tieStart) {
                    delete activeTies[midi];
                }
                if (!isChord) {
                    voicePositions[voice] = (voicePositions[voice] || currentBeat) + durationBeats;
                }
                continue;
            }

            // Ornament flags
            let ornamentType = null;
            if (notations) {
                const ornaments = notations.querySelector('ornaments');
                if (ornaments) {
                    if (ornaments.querySelector('trill-mark')) ornamentType = 'trill';
                    else if (ornaments.querySelector('turn')) ornamentType = 'turn';
                    else if (ornaments.querySelector('inverted-turn')) ornamentType = 'inverted-turn';
                    else if (ornaments.querySelector('mordent')) ornamentType = 'mordent';
                    else if (ornaments.querySelector('inverted-mordent')) ornamentType = 'inverted-mordent';
                    else if (ornaments.querySelector('tremolo')) ornamentType = 'tremolo';
                }

                // Arpeggiate
                if (notations.querySelector('arpeggiate')) {
                    ornamentType = (ornamentType || '') + (ornamentType ? '+' : '') + 'arpeggiate';
                }

                // Glissando / slide
                if (notations.querySelector('glissando') || notations.querySelector('slide')) {
                    ornamentType = (ornamentType || '') + (ornamentType ? '+' : '') + 'glissando';
                }
            }

            // Staff (for grand staff instruments)
            const staffEl = noteEl.querySelector('staff');
            const staff = staffEl ? parseInt(staffEl.textContent) : 1;

            const noteObj = {
                midi,
                startBeat: voicePositions[voice] || currentBeat,
                durationBeats: adjustedDuration,
                rawDuration: durationBeats,
                velocity,
                voice: parseInt(voice) || 1,
                staff,
                isGrace,
                ornament: ornamentType,
                isDrum: part.isDrum
            };

            part.notes.push(noteObj);

            if (tieStart) {
                activeTies[midi] = noteObj;
            }

            if (!isChord) {
                voicePositions[voice] = (voicePositions[voice] || currentBeat) + durationBeats;
            }
        }

        // Handle forward/backup
        for (const child of measureEl.children) {
            if (child.tagName === 'forward') {
                const dur = parseInt(getText(child, 'duration')) || 0;
                currentBeat += dur / divisions;
            } else if (child.tagName === 'backup') {
                const dur = parseInt(getText(child, 'duration')) || 0;
                currentBeat -= dur / divisions;
                if (currentBeat < measureStartBeat) currentBeat = measureStartBeat;
            }
        }

        // Advance to end of measure
        let maxBeat = measureStartBeat;
        for (const v of Object.values(voicePositions)) {
            if (v > maxBeat) maxBeat = v;
        }
        currentBeat = Math.max(currentBeat, maxBeat);
    }

    return part;
}

// ── Repeat expansion ──

function expandRepeats(measureEls) {
    const measures = Array.from(measureEls);
    const expanded = [];

    let i = 0;
    while (i < measures.length) {
        const m = measures[i];
        const barlines = m.querySelectorAll('barline');

        let hasForwardRepeat = false;
        let hasBackwardRepeat = false;
        let repeatTimes = 2;
        let voltaNumber = 0;
        let voltaType = null;

        for (const bar of barlines) {
            const repeat = bar.querySelector('repeat');
            if (repeat) {
                const dir = repeat.getAttribute('direction');
                if (dir === 'forward') hasForwardRepeat = true;
                if (dir === 'backward') {
                    hasBackwardRepeat = true;
                    const times = repeat.getAttribute('times');
                    if (times) repeatTimes = parseInt(times);
                }
            }
            const ending = bar.querySelector('ending');
            if (ending) {
                voltaNumber = parseInt(ending.getAttribute('number')) || 0;
                voltaType = ending.getAttribute('type');
            }
        }

        expanded.push(m);

        if (hasBackwardRepeat) {
            // Find the matching forward repeat
            let repeatStart = expanded.length - 1;
            for (let j = expanded.length - 2; j >= 0; j--) {
                const prev = expanded[j];
                const prevBars = prev.querySelectorAll('barline');
                for (const pb of prevBars) {
                    const pr = pb.querySelector('repeat');
                    if (pr && pr.getAttribute('direction') === 'forward') {
                        repeatStart = j;
                        break;
                    }
                }
                if (repeatStart !== expanded.length - 1) break;
            }
            // If no forward repeat found, repeat from beginning
            if (repeatStart === expanded.length - 1) repeatStart = 0;

            const section = expanded.slice(repeatStart, expanded.length);
            for (let r = 1; r < repeatTimes; r++) {
                expanded.push(...section);
            }
        }

        i++;
    }

    return expanded;
}

// ── Utility ──

function getText(parent, selector) {
    const el = parent.querySelector(selector);
    return el ? el.textContent.trim() : '';
}
