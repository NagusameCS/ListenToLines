// ── General MIDI Instrument Names (for soundfont-player) ──
export const GM_INSTRUMENTS = [
    'acoustic_grand_piano','bright_acoustic_piano','electric_grand_piano','honkytonk_piano',
    'electric_piano_1','electric_piano_2','harpsichord','clavinet',
    'celesta','glockenspiel','music_box','vibraphone',
    'marimba','xylophone','tubular_bells','dulcimer',
    'drawbar_organ','percussive_organ','rock_organ','church_organ',
    'reed_organ','accordion','harmonica','tango_accordion',
    'acoustic_guitar_nylon','acoustic_guitar_steel','electric_guitar_jazz','electric_guitar_clean',
    'electric_guitar_muted','overdriven_guitar','distortion_guitar','guitar_harmonics',
    'acoustic_bass','electric_bass_finger','electric_bass_pick','fretless_bass',
    'slap_bass_1','slap_bass_2','synth_bass_1','synth_bass_2',
    'violin','viola','cello','contrabass',
    'tremolo_strings','pizzicato_strings','orchestral_harp','timpani',
    'string_ensemble_1','string_ensemble_2','synth_strings_1','synth_strings_2',
    'choir_aahs','voice_oohs','synth_choir','orchestra_hit',
    'trumpet','trombone','tuba','muted_trumpet',
    'french_horn','brass_section','synth_brass_1','synth_brass_2',
    'soprano_sax','alto_sax','tenor_sax','baritone_sax',
    'oboe','english_horn','bassoon','clarinet',
    'piccolo','flute','recorder','pan_flute',
    'blown_bottle','shakuhachi','whistle','ocarina',
    'lead_1_square','lead_2_sawtooth','lead_3_calliope','lead_4_chiff',
    'lead_5_charang','lead_6_voice','lead_7_fifths','lead_8_bass_lead',
    'pad_1_new_age','pad_2_warm','pad_3_polysynth','pad_4_choir',
    'pad_5_bowed','pad_6_metallic','pad_7_halo','pad_8_sweep',
    'fx_1_rain','fx_2_soundtrack','fx_3_crystal','fx_4_atmosphere',
    'fx_5_brightness','fx_6_goblins','fx_7_echoes','fx_8_scifi',
    'sitar','banjo','shamisen','koto',
    'kalimba','bagpipe','fiddle','shanai',
    'tinkle_bell','agogo','steel_drums','woodblock',
    'taiko_drum','melodic_tom','synth_drum','reverse_cymbal',
    'guitar_fret_noise','breath_noise','seashore','bird_tweet',
    'telephone_ring','helicopter','applause','gunshot'
];

// ── Note name → semitone within octave ──
export const NOTE_SEMITONES = {
    'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11
};

// ── MusicXML duration type → number of quarter notes ──
export const DURATION_TYPES = {
    '1024th': 1/256, '512th': 1/128, '256th': 1/64, '128th': 1/32,
    '64th': 1/16, '32nd': 1/8, '16th': 1/4, 'eighth': 0.5,
    'quarter': 1, 'half': 2, 'whole': 4, 'breve': 8, 'long': 16, 'maxima': 32
};

// ── Dynamic markings → MIDI velocity (0-127) ──
export const DYNAMICS_VELOCITY = {
    'pppppp': 5, 'ppppp': 10, 'pppp': 15, 'ppp': 24, 'pp': 36,
    'p': 49, 'mp': 64, 'mf': 80, 'f': 96, 'ff': 112,
    'fff': 120, 'ffff': 124, 'fffff': 126, 'ffffff': 127,
    'sfz': 120, 'sffz': 127, 'sfp': 112, 'sfpp': 100,
    'fp': 96, 'rf': 100, 'rfz': 110, 'fz': 112, 'sf': 112
};

// ── Articulation effect multipliers ──
export const ARTICULATIONS = {
    'staccato':      { durationMul: 0.50, velocityMul: 1.0 },
    'staccatissimo': { durationMul: 0.25, velocityMul: 1.0 },
    'accent':        { durationMul: 0.90, velocityMul: 1.3 },
    'strong-accent': { durationMul: 0.85, velocityMul: 1.5 },
    'marcato':       { durationMul: 0.85, velocityMul: 1.4 },
    'tenuto':        { durationMul: 1.00, velocityMul: 1.0 },
    'detached-legato':{ durationMul: 0.80, velocityMul: 1.0 },
    'spiccato':      { durationMul: 0.35, velocityMul: 1.1 },
    'stress':        { durationMul: 0.90, velocityMul: 1.2 },
    'unstress':      { durationMul: 0.90, velocityMul: 0.8 },
    'soft-accent':   { durationMul: 0.90, velocityMul: 1.1 }
};

// ── Key signature: fifths value → key name ──
export const KEY_SIGNATURES = {
    '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb',
    '-2': 'Bb', '-1': 'F', '0': 'C', '1': 'G', '2': 'D',
    '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#'
};

// ── Default instrument mapping by name keywords ──
export const INSTRUMENT_NAME_MAP = {
    'piano': 0, 'keyboard': 0, 'clavichord': 7, 'harpsichord': 6,
    'celesta': 8, 'glockenspiel': 9, 'vibraphone': 11, 'marimba': 12,
    'xylophone': 13, 'tubular': 14, 'dulcimer': 15,
    'organ': 19, 'accordion': 21, 'harmonica': 22,
    'guitar': 24, 'banjo': 105, 'ukulele': 24, 'mandolin': 25,
    'bass guitar': 33, 'electric bass': 33, 'bass': 32,
    'violin': 40, 'viola': 41, 'cello': 42, 'contrabass': 43, 'double bass': 43,
    'harp': 46, 'timpani': 47,
    'strings': 48, 'orchestra': 48, 'ensemble': 48, 'pizzicato': 45,
    'choir': 52, 'voice': 52, 'vocal': 53, 'soprano': 52, 'alto': 52, 'tenor': 52, 'baritone': 52,
    'trumpet': 56, 'trombone': 57, 'tuba': 58, 'horn': 60, 'french horn': 60,
    'brass': 61, 'cornet': 56, 'euphonium': 57, 'flugelhorn': 56, 'bugle': 56,
    'soprano sax': 64, 'alto sax': 65, 'tenor sax': 66, 'baritone sax': 67, 'sax': 65,
    'oboe': 68, 'english horn': 69, 'cor anglais': 69,
    'bassoon': 70, 'contrabassoon': 70,
    'clarinet': 71, 'bass clarinet': 71,
    'piccolo': 72, 'flute': 73, 'recorder': 74, 'pan flute': 75,
    'bagpipe': 109, 'sitar': 104, 'koto': 107, 'kalimba': 108,
    'fiddle': 110, 'shanai': 111,
    'steel drum': 114, 'woodblock': 115,
    'taiko': 116, 'drum': 0, 'percussion': 0, 'snare': 0, 'cymbal': 0
};

// ── GM instrument categories (for grouped picker) ──
export const GM_CATEGORIES = [
    { name: 'Piano', start: 0, end: 7 },
    { name: 'Chromatic Percussion', start: 8, end: 15 },
    { name: 'Organ', start: 16, end: 23 },
    { name: 'Guitar', start: 24, end: 31 },
    { name: 'Bass', start: 32, end: 39 },
    { name: 'Strings', start: 40, end: 47 },
    { name: 'Ensemble', start: 48, end: 55 },
    { name: 'Brass', start: 56, end: 63 },
    { name: 'Reed', start: 64, end: 71 },
    { name: 'Pipe', start: 72, end: 79 },
    { name: 'Synth Lead', start: 80, end: 87 },
    { name: 'Synth Pad', start: 88, end: 95 },
    { name: 'Synth Effects', start: 96, end: 103 },
    { name: 'Ethnic', start: 104, end: 111 },
    { name: 'Percussive', start: 112, end: 119 },
    { name: 'Sound Effects', start: 120, end: 127 }
];

// ── Utility functions ──

/**
 * Convert pitch name + octave + alteration to MIDI note number
 */
export function pitchToMidi(step, octave, alter = 0) {
    const base = NOTE_SEMITONES[step.toUpperCase()];
    if (base === undefined) return 60;
    return (octave + 1) * 12 + base + Math.round(alter);
}

/**
 * Convert MIDI note number to pitch string using flat notation
 * to match SoundFont file naming (e.g., "C4", "Db5", "Bb3")
 */
export function midiToNoteName(midi) {
    const noteNames = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
    const octave = Math.floor(midi / 12) - 1;
    const note = noteNames[midi % 12];
    return `${note}${octave}`;
}

/**
 * Resolve GM program number from instrument name
 */
export function resolveInstrument(name) {
    if (!name) return 0;
    const lower = name.toLowerCase();
    // Check direct mapping
    for (const [key, program] of Object.entries(INSTRUMENT_NAME_MAP)) {
        if (lower.includes(key)) return program;
    }
    return 0; // Default to piano
}

/**
 * Get soundfont instrument name from GM program number
 */
export function gmToSoundfontName(program) {
    return GM_INSTRUMENTS[Math.max(0, Math.min(127, program))] || 'acoustic_grand_piano';
}

/**
 * Clamp a value between min and max
 */
export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}
