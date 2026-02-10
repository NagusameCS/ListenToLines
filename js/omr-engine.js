/**
 * Optical Music Recognition (OMR) Engine
 * Browser-based sheet music recognition using canvas image processing.
 *
 * Pipeline:
 *   1. Grayscale + binarize (adaptive threshold)
 *   2. Detect staff systems via horizontal projection
 *   3. Identify individual staff lines within each system
 *   4. Measure staff spacing to calibrate all size detection
 *   5. Remove staff lines from a working copy
 *   6. Detect note heads via morphological blob analysis
 *   7. Classify filled vs hollow heads
 *   8. Detect stems, flags, beams for rhythm
 *   9. Map vertical position to pitch (treble/bass clef heuristic)
 *  10. Build normalized score compatible with AudioEngine
 */

import { pitchToMidi } from './constants.js';

// ── Public API ──

/**
 * Run OMR on an array of rendered canvas pages.
 * Returns a score object identical to MusicXML/MIDI parser output.
 */
export async function recognizePages(canvases, onProgress) {
    const allParts = [];
    let beatOffset = 0;

    for (let p = 0; p < canvases.length; p++) {
        if (onProgress) onProgress(`Scanning page ${p + 1} of ${canvases.length}...`);
        // Small async yield so the UI can update
        await sleep(10);

        const pageNotes = processPage(canvases[p], beatOffset, p);
        if (pageNotes.notes.length > 0) {
            // Merge into running list
            allParts.push(...pageNotes.notes);
            beatOffset = pageNotes.nextBeat;
        } else {
            // Even if no notes found, advance a bit so pages don't overlap
            beatOffset += 16;
        }
    }

    if (allParts.length === 0) {
        return null;
    }

    // Split notes by staff: staff 1 = treble (right hand), staff 2 = bass (left hand)
    const trebleNotes = [];
    const bassNotes = [];

    for (const n of allParts) {
        if (n.staff === 2) {
            bassNotes.push(n);
        } else {
            trebleNotes.push(n);
        }
    }

    const parts = [];

    if (trebleNotes.length > 0) {
        parts.push({
            name: 'Right Hand',
            program: 0,
            channel: 0,
            isDrum: false,
            notes: trebleNotes
        });
    }

    if (bassNotes.length > 0) {
        parts.push({
            name: 'Left Hand',
            program: 0,
            channel: 1,
            isDrum: false,
            notes: bassNotes
        });
    }

    // Fallback: if no staff differentiation was detected, use single part
    if (parts.length === 0) {
        parts.push({
            name: 'Piano',
            program: 0,
            channel: 0,
            isDrum: false,
            notes: allParts
        });
    }

    let totalDurationBeats = 0;
    for (const n of allParts) {
        const end = n.startBeat + n.durationBeats;
        if (end > totalDurationBeats) totalDurationBeats = end;
    }

    return {
        title: 'PDF Sheet Music',
        composer: '',
        parts,
        tempos: [{ beat: 0, bpm: 100 }],
        timeSignatures: [{ beat: 0, numerator: 4, denominator: 4 }],
        keySignatures: [{ beat: 0, fifths: 0, mode: 'major' }],
        totalDurationBeats
    };
}

// ── Page processing ──

function processPage(canvas, beatOffset, pageIndex) {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, w, h);

    // Step 1: grayscale + binarize
    const gray = toGrayscale(imageData.data, w, h);
    const binary = adaptiveBinarize(gray, w, h);

    // Step 2: detect staff systems via horizontal projection
    const staffSystems = detectStaffSystems(binary, w, h);

    if (staffSystems.length === 0) {
        return { notes: [], nextBeat: beatOffset };
    }

    const allNotes = [];
    let currentBeat = beatOffset;

    for (const system of staffSystems) {
        const result = processStaffSystem(binary, w, h, system, currentBeat, pageIndex);
        allNotes.push(...result.notes);
        currentBeat = result.nextBeat;
    }

    return { notes: allNotes, nextBeat: currentBeat };
}

// ── Image processing primitives ──

function toGrayscale(data, w, h) {
    const gray = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    return gray;
}

function adaptiveBinarize(gray, w, h) {
    // Sauvola-inspired adaptive threshold
    const binary = new Uint8Array(w * h);
    const blockSize = Math.max(15, Math.round(Math.min(w, h) / 40) | 1);
    const half = blockSize >> 1;

    // Integral image for fast mean computation
    const integral = new Float64Array((w + 1) * (h + 1));
    const integralSq = new Float64Array((w + 1) * (h + 1));

    for (let y = 0; y < h; y++) {
        let rowSum = 0, rowSumSq = 0;
        for (let x = 0; x < w; x++) {
            const v = gray[y * w + x];
            rowSum += v;
            rowSumSq += v * v;
            integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
            integralSq[(y + 1) * (w + 1) + (x + 1)] = integralSq[y * (w + 1) + (x + 1)] + rowSumSq;
        }
    }

    const k = 0.2;
    const R = 128;

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const x1 = Math.max(0, x - half);
            const y1 = Math.max(0, y - half);
            const x2 = Math.min(w - 1, x + half);
            const y2 = Math.min(h - 1, y + half);
            const area = (x2 - x1 + 1) * (y2 - y1 + 1);

            const sum = integral[(y2 + 1) * (w + 1) + (x2 + 1)]
                      - integral[y1 * (w + 1) + (x2 + 1)]
                      - integral[(y2 + 1) * (w + 1) + x1]
                      + integral[y1 * (w + 1) + x1];

            const sumSq = integralSq[(y2 + 1) * (w + 1) + (x2 + 1)]
                        - integralSq[y1 * (w + 1) + (x2 + 1)]
                        - integralSq[(y2 + 1) * (w + 1) + x1]
                        + integralSq[y1 * (w + 1) + x1];

            const mean = sum / area;
            const variance = (sumSq / area) - mean * mean;
            const stddev = Math.sqrt(Math.max(0, variance));

            const threshold = mean * (1 + k * (stddev / R - 1));
            binary[y * w + x] = gray[y * w + x] <= threshold ? 1 : 0;
        }
    }

    return binary;
}

// ── Staff detection ──

function detectStaffSystems(binary, w, h) {
    // Horizontal projection: count black pixels per row
    const hProj = new Float64Array(h);
    for (let y = 0; y < h; y++) {
        let count = 0;
        for (let x = 0; x < w; x++) {
            if (binary[y * w + x]) count++;
        }
        hProj[y] = count / w;  // Ratio of black pixels
    }

    // Staff lines are thin horizontal rows with high black ratios
    // Find peaks in horizontal projection
    const threshold = 0.15;  // At least 15% of row width is black
    const lineRows = [];

    for (let y = 0; y < h; y++) {
        if (hProj[y] >= threshold) {
            lineRows.push(y);
        }
    }

    if (lineRows.length === 0) return [];

    // Cluster adjacent rows into individual staff lines
    const lineClusters = [];
    let clusterStart = lineRows[0];
    let clusterEnd = lineRows[0];

    for (let i = 1; i < lineRows.length; i++) {
        if (lineRows[i] <= clusterEnd + 2) {
            clusterEnd = lineRows[i];
        } else {
            lineClusters.push({ y: Math.round((clusterStart + clusterEnd) / 2), thickness: clusterEnd - clusterStart + 1 });
            clusterStart = lineRows[i];
            clusterEnd = lineRows[i];
        }
    }
    lineClusters.push({ y: Math.round((clusterStart + clusterEnd) / 2), thickness: clusterEnd - clusterStart + 1 });

    // Group into 5-line staves
    // Adjacent staff lines within a staff have consistent spacing
    const staves = groupIntoStaves(lineClusters);

    // Group staves into systems (vertically close staves = same system)
    const systems = groupIntoSystems(staves);

    return systems;
}

function groupIntoStaves(lineClusters) {
    if (lineClusters.length < 5) return [];

    const staves = [];
    let i = 0;

    while (i <= lineClusters.length - 5) {
        // Check if next 5 lines form a staff (consistent spacing)
        const candidate = lineClusters.slice(i, i + 5);
        const spacings = [];
        for (let j = 1; j < 5; j++) {
            spacings.push(candidate[j].y - candidate[j - 1].y);
        }

        const avgSpacing = spacings.reduce((a, b) => a + b, 0) / spacings.length;
        const maxDev = Math.max(...spacings.map(s => Math.abs(s - avgSpacing)));

        // Spacing should be consistent (within 40% of average)
        if (avgSpacing > 3 && maxDev < avgSpacing * 0.4) {
            staves.push({
                lines: candidate.map(c => c.y),
                spacing: avgSpacing,
                top: candidate[0].y,
                bottom: candidate[4].y,
                thickness: candidate[0].thickness
            });
            i += 5;
        } else {
            i++;
        }
    }

    return staves;
}

function groupIntoSystems(staves) {
    if (staves.length === 0) return [];

    const systems = [];
    let current = { staves: [staves[0]], top: staves[0].top, bottom: staves[0].bottom };

    for (let i = 1; i < staves.length; i++) {
        const gap = staves[i].top - current.bottom;
        const avgSpacing = current.staves[0].spacing;

        // If gap is less than ~3x staff spacing, it is the same system (e.g., grand staff)
        if (gap < avgSpacing * 4) {
            current.staves.push(staves[i]);
            current.bottom = staves[i].bottom;
        } else {
            systems.push(current);
            current = { staves: [staves[i]], top: staves[i].top, bottom: staves[i].bottom };
        }
    }
    systems.push(current);

    return systems;
}

// ── Staff system processing ──

function processStaffSystem(binary, w, h, system, beatOffset, pageIndex) {
    const notes = [];
    const firstStaff = system.staves[0];
    const staffSpace = firstStaff.spacing;

    // Define region of interest (with padding above and below)
    const pad = staffSpace * 3;
    const regionTop = Math.max(0, system.top - pad);
    const regionBottom = Math.min(h - 1, system.bottom + pad);

    // Remove staff lines from a copy for cleaner note detection
    const cleaned = removeStaffLines(binary, w, h, system);

    // Detect note head candidates via connected component labeling
    const noteHeads = detectNoteHeads(cleaned, binary, w, h, system, staffSpace);

    // Sort note heads left to right
    noteHeads.sort((a, b) => a.cx - b.cx);

    // Map each note head to pitch and rhythm
    let currentBeat = beatOffset;
    let prevX = -Infinity;
    const chordThreshold = staffSpace * 0.8;

    for (let i = 0; i < noteHeads.length; i++) {
        const nh = noteHeads[i];

        // Determine if this is part of a chord (same x as previous)
        const isChord = (nh.cx - prevX) < chordThreshold && i > 0;

        // Determine pitch from y position
        const pitch = yToPitch(nh.cy, system);

        // Determine duration from head type
        const durationBeats = headToDuration(nh, staffSpace, binary, w, h);

        if (!isChord) {
            currentBeat += (i > 0 ? noteHeads[i - 1].assignedDuration || 1 : 0);
        }

        const midi = pitchToMidi(pitch.step, pitch.octave, pitch.alter);

        const noteObj = {
            midi: Math.max(21, Math.min(108, midi)),
            startBeat: currentBeat,
            durationBeats,
            rawDuration: durationBeats,
            velocity: 80,
            voice: 1,
            staff: pitch.staffIndex + 1,
            isGrace: false,
            ornament: null,
            isDrum: false,
            _cx: nh.cx / w,
            _systemTop: Math.max(0, (system.top - staffSpace * 2) / h),
            _systemBottom: Math.min(1, (system.bottom + staffSpace * 2) / h),
            _pageIndex: pageIndex !== undefined ? pageIndex : 0
        };

        nh.assignedDuration = durationBeats;
        notes.push(noteObj);

        if (!isChord) {
            prevX = nh.cx;
        }
    }

    // Advance past the last note
    const lastDur = noteHeads.length > 0 ? (noteHeads[noteHeads.length - 1].assignedDuration || 1) : 4;
    const nextBeat = currentBeat + lastDur;

    return { notes, nextBeat };
}

// ── Staff line removal ──

function removeStaffLines(binary, w, h, system) {
    const cleaned = new Uint8Array(binary);

    for (const staff of system.staves) {
        for (const lineY of staff.lines) {
            const halfThick = Math.ceil(staff.thickness / 2) + 1;
            for (let dy = -halfThick; dy <= halfThick; dy++) {
                const y = lineY + dy;
                if (y < 0 || y >= h) continue;
                for (let x = 0; x < w; x++) {
                    if (binary[y * w + x]) {
                        // Check if this pixel is part of a staff line (not a note)
                        // Staff line pixels have few black pixels directly above and below
                        const above = (y - halfThick - 1 >= 0) ? binary[(y - halfThick - 1) * w + x] : 0;
                        const below = (y + halfThick + 1 < h) ? binary[(y + halfThick + 1) * w + x] : 0;

                        // If neither above nor below is black, it's likely just a line
                        if (!above && !below) {
                            cleaned[y * w + x] = 0;
                        }
                    }
                }
            }
        }
    }

    return cleaned;
}

// ── Note head detection ──

function detectNoteHeads(cleaned, original, w, h, system, staffSpace) {
    const noteHeads = [];
    const visited = new Uint8Array(w * h);

    // Expected note head dimensions
    const minW = staffSpace * 0.5;
    const maxW = staffSpace * 2.5;
    const minH = staffSpace * 0.4;
    const maxH = staffSpace * 2.0;
    const minArea = staffSpace * staffSpace * 0.15;
    const maxArea = staffSpace * staffSpace * 4.5;

    // Scan region around staves
    const pad = staffSpace * 4;
    const scanTop = Math.max(0, Math.round(system.top - pad));
    const scanBottom = Math.min(h - 1, Math.round(system.bottom + pad));

    for (let y = scanTop; y <= scanBottom; y++) {
        for (let x = 0; x < w; x++) {
            if (!cleaned[y * w + x] || visited[y * w + x]) continue;

            // Flood-fill connected component
            const component = floodFill(cleaned, w, h, x, y, visited);

            if (!component) continue;

            const cw = component.maxX - component.minX + 1;
            const ch = component.maxY - component.minY + 1;
            const area = component.pixels;

            // Filter by size
            if (cw < minW || cw > maxW) continue;
            if (ch < minH || ch > maxH) continue;
            if (area < minArea || area > maxArea) continue;

            // Check aspect ratio (note heads are roughly circular to slightly wide)
            const aspect = cw / ch;
            if (aspect < 0.4 || aspect > 3.0) continue;

            // Check fill ratio (compactness)
            const boundingArea = cw * ch;
            const fillRatio = area / boundingArea;
            if (fillRatio < 0.2) continue;

            // Determine if filled or hollow
            const isFilled = fillRatio > 0.55;

            // Check that center is near a staff
            const cy = component.cy;
            let nearStaff = false;
            for (const staff of system.staves) {
                const dist = Math.min(
                    Math.abs(cy - staff.top),
                    Math.abs(cy - staff.bottom),
                    ...staff.lines.map(l => Math.abs(cy - l))
                );
                if (dist < staffSpace * 4) {
                    nearStaff = true;
                    break;
                }
            }
            if (!nearStaff) continue;

            // Detect stem by looking for vertical black runs above or below
            const hasStem = detectStem(original, w, h, component, staffSpace);

            // Count flags/beams for shorter durations
            const flags = hasStem ? detectFlags(original, w, h, component, staffSpace) : 0;

            noteHeads.push({
                cx: component.cx,
                cy: component.cy,
                width: cw,
                height: ch,
                filled: isFilled,
                hasStem,
                flags,
                area
            });
        }
    }

    // Deduplicate: remove overlapping detections
    return deduplicateHeads(noteHeads, staffSpace);
}

function floodFill(binary, w, h, startX, startY, visited) {
    const stack = [[startX, startY]];
    let pixels = 0;
    let minX = startX, maxX = startX, minY = startY, maxY = startY;
    let sumX = 0, sumY = 0;

    while (stack.length > 0) {
        const [x, y] = stack.pop();

        if (x < 0 || x >= w || y < 0 || y >= h) continue;
        if (!binary[y * w + x] || visited[y * w + x]) continue;

        visited[y * w + x] = 1;
        pixels++;
        sumX += x;
        sumY += y;

        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        // Limit component size to avoid runaway fills on large black areas
        if (pixels > 5000) return null;

        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }

    if (pixels < 3) return null;

    return {
        minX, maxX, minY, maxY,
        cx: sumX / pixels,
        cy: sumY / pixels,
        pixels
    };
}

function detectStem(binary, w, h, component, staffSpace) {
    const cx = Math.round(component.cx);
    const minStemLen = staffSpace * 1.5;

    // Check for vertical runs above
    let runUp = 0;
    for (let y = component.minY - 1; y >= Math.max(0, component.minY - staffSpace * 5); y--) {
        // Check a narrow band around the edges of the note head
        let found = false;
        for (let dx = -2; dx <= 2; dx++) {
            const x = cx + dx;
            if (x >= 0 && x < w && binary[y * w + x]) {
                found = true;
                break;
            }
        }
        if (found) runUp++;
        else if (runUp > 0) break;
    }

    // Check for vertical runs below
    let runDown = 0;
    for (let y = component.maxY + 1; y < Math.min(h, component.maxY + staffSpace * 5); y++) {
        let found = false;
        for (let dx = -2; dx <= 2; dx++) {
            const x = cx + dx;
            if (x >= 0 && x < w && binary[y * w + x]) {
                found = true;
                break;
            }
        }
        if (found) runDown++;
        else if (runDown > 0) break;
    }

    return runUp >= minStemLen || runDown >= minStemLen;
}

function detectFlags(binary, w, h, component, staffSpace) {
    // Flags appear as small horizontal extensions at the end of stems
    // Simple heuristic: check density of black pixels in a small region
    // at the tip of the stem
    const cx = Math.round(component.cx);

    // Determine stem direction (up or down)
    let stemUp = false;
    for (let y = component.minY - 1; y >= Math.max(0, component.minY - staffSpace * 3); y--) {
        if (binary[y * w + cx]) { stemUp = true; break; }
    }

    let flags = 0;
    if (stemUp) {
        // Check for flag-like density to the right of stem tip
        const tipY = Math.max(0, component.minY - Math.round(staffSpace * 2.5));
        const region = countBlackInRegion(binary, w, h,
            cx, tipY, cx + Math.round(staffSpace * 1.5), tipY + Math.round(staffSpace * 2));
        const regionArea = staffSpace * 1.5 * staffSpace * 2;
        if (regionArea > 0) {
            const density = region / regionArea;
            if (density > 0.15) flags = 1;
            if (density > 0.30) flags = 2;
            if (density > 0.45) flags = 3;
        }
    } else {
        const tipY = Math.min(h - 1, component.maxY + Math.round(staffSpace * 0.5));
        const region = countBlackInRegion(binary, w, h,
            cx, tipY, cx + Math.round(staffSpace * 1.5), tipY + Math.round(staffSpace * 2));
        const regionArea = staffSpace * 1.5 * staffSpace * 2;
        if (regionArea > 0) {
            const density = region / regionArea;
            if (density > 0.15) flags = 1;
            if (density > 0.30) flags = 2;
            if (density > 0.45) flags = 3;
        }
    }

    return flags;
}

function countBlackInRegion(binary, w, h, x1, y1, x2, y2) {
    let count = 0;
    x1 = Math.max(0, Math.round(x1));
    y1 = Math.max(0, Math.round(y1));
    x2 = Math.min(w - 1, Math.round(x2));
    y2 = Math.min(h - 1, Math.round(y2));
    for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) {
            if (binary[y * w + x]) count++;
        }
    }
    return count;
}

function deduplicateHeads(noteHeads, staffSpace) {
    const threshold = staffSpace * 0.6;
    const result = [];
    const used = new Set();

    for (let i = 0; i < noteHeads.length; i++) {
        if (used.has(i)) continue;

        let best = noteHeads[i];
        for (let j = i + 1; j < noteHeads.length; j++) {
            if (used.has(j)) continue;
            const dx = Math.abs(noteHeads[j].cx - best.cx);
            const dy = Math.abs(noteHeads[j].cy - best.cy);
            if (dx < threshold && dy < threshold) {
                // Keep the one with larger area (more confident detection)
                if (noteHeads[j].area > best.area) best = noteHeads[j];
                used.add(j);
            }
        }
        used.add(i);
        result.push(best);
    }

    return result;
}

// ── Pitch mapping ──

function yToPitch(cy, system) {
    // Find the closest staff
    let closestStaff = null;
    let closestDist = Infinity;
    let staffIndex = 0;

    for (let s = 0; s < system.staves.length; s++) {
        const staff = system.staves[s];
        const staffMid = (staff.top + staff.bottom) / 2;
        const dist = Math.abs(cy - staffMid);
        if (dist < closestDist) {
            closestDist = dist;
            closestStaff = staff;
            staffIndex = s;
        }
    }

    if (!closestStaff) {
        return { step: 'C', octave: 4, alter: 0, staffIndex: 0 };
    }

    const spacing = closestStaff.spacing;

    // Middle line of the staff (line index 2, 0-based)
    const middleLineY = closestStaff.lines[2];

    // Distance from middle line, in half-spaces (each half-space = one diatonic step)
    // Negative = above (higher pitch), positive = below (lower pitch)
    const halfSpaces = (cy - middleLineY) / (spacing / 2);
    const steps = -Math.round(halfSpaces);

    // Determine clef heuristic:
    // If this is the first (top) staff of a 2-staff system, assume treble clef
    // If second (bottom) staff, assume bass clef
    // If single staff system, assume treble clef
    const isTopStaff = staffIndex === 0;
    const hasTwoStaves = system.staves.length >= 2;
    const isBassClef = hasTwoStaves && !isTopStaff;

    if (isBassClef) {
        // Bass clef: middle line (3rd line) = D3
        return stepsFromReference(steps, 'D', 3, staffIndex);
    } else {
        // Treble clef: middle line (3rd line) = B4
        return stepsFromReference(steps, 'B', 4, staffIndex);
    }
}

function stepsFromReference(steps, refStep, refOctave, staffIndex) {
    const scale = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
    const refIndex = scale.indexOf(refStep);

    let noteIndex = refIndex + steps;
    let octave = refOctave;

    while (noteIndex >= 7) {
        noteIndex -= 7;
        octave++;
    }
    while (noteIndex < 0) {
        noteIndex += 7;
        octave--;
    }

    return { step: scale[noteIndex], octave, alter: 0, staffIndex: staffIndex || 0 };
}

// ── Duration mapping ──

function headToDuration(noteHead, staffSpace) {
    if (!noteHead.filled && !noteHead.hasStem) {
        // Whole note
        return 4;
    }
    if (!noteHead.filled && noteHead.hasStem) {
        // Half note
        return 2;
    }
    if (noteHead.filled && noteHead.hasStem) {
        // Quarter or shorter
        if (noteHead.flags >= 3) return 0.125;   // 32nd
        if (noteHead.flags >= 2) return 0.25;    // 16th
        if (noteHead.flags >= 1) return 0.5;     // 8th
        return 1;  // Quarter
    }
    // Default: quarter
    return 1;
}

// ── Utility ──

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
