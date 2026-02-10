/**
 * ListenToLines - Main Application Controller
 * Orchestrates file loading, parsing, playback, and UI updates.
 * Includes rectangular region selection tool for instrument assignment on PDFs.
 */

import { parseMusicXML } from './musicxml-parser.js';
import { parseMIDI } from './midi-parser.js';
import { AudioEngine } from './audio-engine.js';
import { PDFHandler } from './pdf-handler.js';
import { GM_INSTRUMENTS, GM_CATEGORIES } from './constants.js';

class App {
    constructor() {
        this.engine = new AudioEngine();
        this.pdfHandler = new PDFHandler();
        this.score = null;
        this.fileName = '';
        this.isPlaying = false;
        this.isPaused = false;
        this.isLoading = false;
        this.mutedParts = new Set();
        this.pdfCursors = [];
        this.pdfHighlights = [];
        this.pdfTimeline = [];

        // Region tool state (PDF instrument assignment)
        this.isPDF = false;
        this.omrNotes = [];       // flat array of all OMR notes
        this.omrSystems = [];     // system geometry from OMR
        this.regions = [];        // { id, relTop, relBot, program, name, color }
        this.regionIdCounter = 0;
        this.selectingRegion = false;
        this.selStart = null;
        this.selPageIdx = -1;

        this.initDOM();
        this.initEvents();
    }

    // -- DOM references --

    initDOM() {
        this.dropZone = document.getElementById('drop-zone');
        this.fileInput = document.getElementById('file-input');
        this.browseBtn = document.getElementById('browse-btn');

        this.uploadSection = document.getElementById('upload-section');
        this.playerSection = document.getElementById('player-section');
        this.loadingOverlay = document.getElementById('loading-overlay');
        this.loadingText = document.getElementById('loading-text');

        this.scoreTitle = document.getElementById('score-title');
        this.scoreComposer = document.getElementById('score-composer');
        this.scoreInfo = document.getElementById('score-info');
        this.partsContainer = document.getElementById('parts-container');
        this.pdfPreview = document.getElementById('pdf-preview');

        this.playBtn = document.getElementById('play-btn');
        this.pauseBtn = document.getElementById('pause-btn');
        this.stopBtn = document.getElementById('stop-btn');
        this.exportBtn = document.getElementById('export-btn');
        this.newFileBtn = document.getElementById('new-file-btn');

        this.progressBar = document.getElementById('progress-fill');
        this.progressContainer = document.getElementById('progress-bar');
        this.timeDisplay = document.getElementById('time-display');
        this.beatDisplay = document.getElementById('beat-display');

        this.volumeSlider = document.getElementById('volume-slider');
        this.tempoSlider = document.getElementById('tempo-slider');
        this.tempoValue = document.getElementById('tempo-value');

        this.errorDisplay = document.getElementById('error-display');
        this.errorText = document.getElementById('error-text');
        this.errorClose = document.getElementById('error-close');
    }

    // -- Event binding --

    initEvents() {
        this.browseBtn.addEventListener('click', () => this.fileInput.click());
        this.fileInput.addEventListener('change', (e) => this.handleFiles(e.target.files));

        this.dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            this.dropZone.classList.add('drag-over');
        });
        this.dropZone.addEventListener('dragleave', () => {
            this.dropZone.classList.remove('drag-over');
        });
        this.dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            this.dropZone.classList.remove('drag-over');
            this.handleFiles(e.dataTransfer.files);
        });

        this.playBtn.addEventListener('click', () => this.play());
        this.pauseBtn.addEventListener('click', () => this.togglePause());
        this.stopBtn.addEventListener('click', () => this.stop());
        this.exportBtn.addEventListener('click', () => this.exportWAV());
        this.newFileBtn.addEventListener('click', () => this.reset());

        this.progressContainer.addEventListener('click', (e) => {
            if (!this.score) return;
            const rect = this.progressContainer.getBoundingClientRect();
            const ratio = (e.clientX - rect.left) / rect.width;
            const beat = ratio * this.score.totalDurationBeats;
            this.engine.seekTo(beat);
        });

        this.volumeSlider.addEventListener('input', (e) => {
            this.engine.setVolume(parseFloat(e.target.value));
        });

        this.tempoSlider.addEventListener('input', (e) => {
            const rate = parseFloat(e.target.value);
            this.engine.setPlaybackRate(rate);
            this.tempoValue.textContent = Math.round(rate * 100) + '%';
        });

        this.errorClose.addEventListener('click', () => {
            this.errorDisplay.classList.add('hidden');
        });

        document.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
            if (e.code === 'Space') {
                e.preventDefault();
                if (this.isPlaying) this.togglePause();
                else this.play();
            } else if (e.code === 'Escape') {
                this.stop();
            }
        });

        this.engine.onProgress = (beat, totalBeats, elapsed, totalTime) => {
            this.updateProgress(beat, totalBeats, elapsed, totalTime);
        };
        this.engine.onEnd = () => {
            this.isPlaying = false;
            this.isPaused = false;
            this.updateTransportUI();
            this.clearPDFCursor();
        };
    }

    // -- File handling --

    async handleFiles(files) {
        if (!files || files.length === 0) return;
        const file = files[0];
        this.fileName = file.name;
        const ext = file.name.toLowerCase().split('.').pop();
        this.showLoading('Reading file...');

        try {
            const buffer = await file.arrayBuffer();
            if (ext === 'pdf') {
                await this.handlePDF(buffer);
            } else if (ext === 'mid' || ext === 'midi') {
                this.isPDF = false;
                await this.handleMIDI(buffer);
            } else if (ext === 'xml' || ext === 'musicxml' || ext === 'mxl') {
                this.isPDF = false;
                await this.handleMusicXML(buffer, ext);
            } else {
                const bytes = new Uint8Array(buffer.slice(0, 4));
                if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
                    this.isPDF = false;
                    await this.handleMusicXML(buffer, 'mxl');
                } else if (bytes[0] === 0x4D && bytes[1] === 0x54) {
                    this.isPDF = false;
                    await this.handleMIDI(buffer);
                } else if (bytes[0] === 0x25 && bytes[1] === 0x50) {
                    await this.handlePDF(buffer);
                } else {
                    const text = new TextDecoder().decode(buffer);
                    if (text.includes('<score-partwise') || text.includes('<score-timewise')) {
                        this.isPDF = false;
                        await this.handleMusicXML(text, 'xml');
                    } else {
                        throw new Error('Unsupported file type: .' + ext);
                    }
                }
            }
        } catch (err) {
            this.hideLoading();
            this.showError(err.message || 'Failed to process file');
            console.error(err);
        }
    }

    async handleMusicXML(data, ext) {
        this.showLoading('Parsing MusicXML...');
        this.score = await parseMusicXML(data);
        this.showLoading('Loading instruments...');
        await this.preparePlayback();
    }

    async handleMIDI(buffer) {
        this.showLoading('Parsing MIDI...');
        this.score = parseMIDI(buffer);
        this.showLoading('Loading instruments...');
        await this.preparePlayback();
    }

    async handlePDF(buffer) {
        this.isPDF = true;
        this.showLoading('Processing PDF...');
        const result = await this.pdfHandler.load(buffer, (msg) => this.showLoading(msg));

        if (result.type === 'musicxml') {
            this.isPDF = false;
            this.showLoading('Parsing embedded MusicXML...');
            this.score = await parseMusicXML(result.data);
            this.showLoading('Loading instruments...');
            await this.preparePlayback();
        } else if (result.type === 'omr-score' && result.score) {
            this.omrNotes = result.score._allNotes || [];
            this.omrSystems = result.systems || result.score._systems || [];
            this.score = result.score;
            this.regions = [];
            this.regionIdCounter = 0;

            // Auto-create regions from detected staves
            this.autoCreateRegions();
            this.rebuildPartsFromRegions();
            this.buildPDFTimeline();

            this.showLoading('Loading instruments...');
            await this.preparePlayback();
            this.showPDFPages(result.pages);
        } else {
            this.hideLoading();
            this.showPDFPreviewNoScore(result);
        }
    }

    // -- Auto region creation from staff geometry --

    autoCreateRegions() {
        if (this.omrSystems.length === 0) return;

        // Use the first system as the reference for vertical structure
        const ref = this.omrSystems[0];
        if (!ref.staves || ref.staves.length === 0) return;

        const sysH = ref.bottom - ref.top;
        if (sysH <= 0) return;

        const colors = [
            '#2563eb', '#dc2626', '#16a34a', '#9333ea',
            '#ea580c', '#0891b2', '#be185d', '#4f46e5'
        ];

        for (let i = 0; i < ref.staves.length; i++) {
            const st = ref.staves[i];
            const relTop = Math.max(0, (st.top - ref.top) / sysH);
            const relBot = Math.min(1, (st.bottom - ref.top) / sysH);

            const name = ref.staves.length === 2
                ? (i === 0 ? 'Right Hand' : 'Left Hand')
                : 'Staff ' + (i + 1);

            this.regions.push({
                id: ++this.regionIdCounter,
                relTop,
                relBot,
                program: 0,
                name,
                color: colors[i % colors.length]
            });
        }
    }

    // -- Rebuild parts from regions --

    rebuildPartsFromRegions() {
        if (!this.score || this.omrNotes.length === 0) return;

        if (this.regions.length === 0) {
            this.score.parts = [{
                name: 'All Notes',
                program: 0,
                channel: 0,
                isDrum: false,
                notes: this.omrNotes
            }];
            return;
        }

        const parts = this.regions.map(r => ({
            name: r.name,
            program: r.program,
            channel: 0,
            isDrum: false,
            notes: [],
            _regionId: r.id,
            _color: r.color
        }));

        for (const note of this.omrNotes) {
            const sysTop = note._systemTop;
            const sysBot = note._systemBottom;
            const sysH = sysBot - sysTop;
            if (sysH <= 0) continue;

            const noteRelY = (note._cy - sysTop) / sysH;

            let bestIdx = -1;
            let bestDist = Infinity;

            for (let r = 0; r < this.regions.length; r++) {
                const reg = this.regions[r];
                if (noteRelY >= reg.relTop && noteRelY <= reg.relBot) {
                    bestIdx = r;
                    bestDist = 0;
                    break;
                }
                const dist = Math.min(
                    Math.abs(noteRelY - reg.relTop),
                    Math.abs(noteRelY - reg.relBot)
                );
                if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = r;
                }
            }

            if (bestIdx >= 0 && bestDist < 0.15) {
                parts[bestIdx].notes.push(note);
            }
        }

        this.score.parts = parts.filter(p => p.notes.length > 0);

        if (this.score.parts.length === 0) {
            this.score.parts = [{
                name: 'All Notes',
                program: 0,
                channel: 0,
                isDrum: false,
                notes: this.omrNotes
            }];
        }
    }

    async preparePlayback() {
        if (!this.score || this.score.parts.length === 0) {
            throw new Error('No playable parts found in the file');
        }

        await this.engine.init();

        const programs = new Set();
        let needPerc = false;
        for (const part of this.score.parts) {
            if (part.isDrum) needPerc = true;
            else programs.add(part.program);
        }

        let loaded = 0;
        const total = programs.size + (needPerc ? 1 : 0);

        for (const prog of programs) {
            this.showLoading('Loading instruments (' + (loaded + 1) + '/' + total + ')...');
            await this.engine.loadInstrument(prog);
            loaded++;
        }
        if (needPerc) {
            this.showLoading('Loading percussion...');
            await this.engine.loadPercussion();
        }

        this.hideLoading();
        this.showPlayer();
    }

    // -- PDF Preview with Selection Tool --

    showPDFPages(pages) {
        if (!pages || pages.length === 0) return;
        this.pdfPreview.classList.remove('hidden');
        this.pdfPreview.innerHTML = '';
        this.pdfCursors = [];
        this.pdfHighlights = [];

        // Toolbar above pages
        const toolbar = document.createElement('div');
        toolbar.className = 'pdf-toolbar';
        toolbar.innerHTML =
            '<span class="pdf-toolbar-label">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>' +
            '<line x1="3" y1="9" x2="21" y2="9"></line>' +
            '<line x1="3" y1="15" x2="21" y2="15"></line>' +
            '</svg> Draw a rectangle over a staff to assign an instrument' +
            '</span>';
        this.pdfPreview.appendChild(toolbar);

        for (let i = 0; i < pages.length; i++) {
            const wrapper = document.createElement('div');
            wrapper.className = 'pdf-page';
            wrapper.dataset.pageIdx = i;

            const canvas = pages[i];
            canvas.style.width = '100%';
            canvas.style.height = 'auto';
            wrapper.appendChild(canvas);

            // Region overlays
            const regionLayer = document.createElement('div');
            regionLayer.className = 'pdf-region-layer';
            wrapper.appendChild(regionLayer);

            // Selection rectangle
            const selRect = document.createElement('div');
            selRect.className = 'pdf-sel-rect';
            wrapper.appendChild(selRect);

            // Playback highlight and cursor
            const highlight = document.createElement('div');
            highlight.className = 'pdf-system-highlight';
            wrapper.appendChild(highlight);

            const cursor = document.createElement('div');
            cursor.className = 'pdf-cursor';
            wrapper.appendChild(cursor);

            this.pdfCursors.push(cursor);
            this.pdfHighlights.push(highlight);

            this.initSelectionTool(wrapper, i);
            this.pdfPreview.appendChild(wrapper);
        }

        this.renderRegionOverlays();
    }

    initSelectionTool(wrapper, pageIdx) {
        const selRect = wrapper.querySelector('.pdf-sel-rect');
        let startX = 0, startY = 0;

        const getPos = (e) => {
            const rect = wrapper.getBoundingClientRect();
            const touch = e.touches ? e.touches[0] : e;
            return {
                x: (touch.clientX - rect.left) / rect.width,
                y: (touch.clientY - rect.top) / rect.height
            };
        };

        const onStart = (e) => {
            if (e.button && e.button !== 0) return;
            e.preventDefault();
            const pos = getPos(e);
            startX = pos.x;
            startY = pos.y;
            this.selPageIdx = pageIdx;
            this.selectingRegion = true;
            selRect.classList.add('active');
            selRect.style.left = (startX * 100) + '%';
            selRect.style.top = (startY * 100) + '%';
            selRect.style.width = '0';
            selRect.style.height = '0';
        };

        const onMove = (e) => {
            if (!this.selectingRegion || this.selPageIdx !== pageIdx) return;
            e.preventDefault();
            const pos = getPos(e);
            const x1 = Math.min(startX, pos.x);
            const y1 = Math.min(startY, pos.y);
            const x2 = Math.max(startX, pos.x);
            const y2 = Math.max(startY, pos.y);
            selRect.style.left = (x1 * 100) + '%';
            selRect.style.top = (y1 * 100) + '%';
            selRect.style.width = ((x2 - x1) * 100) + '%';
            selRect.style.height = ((y2 - y1) * 100) + '%';
        };

        const onEnd = (e) => {
            if (!this.selectingRegion || this.selPageIdx !== pageIdx) return;
            this.selectingRegion = false;
            selRect.classList.remove('active');

            const pos = e.changedTouches ? getPos(e.changedTouches[0]) : getPos(e);
            const y1 = Math.min(startY, pos.y);
            const y2 = Math.max(startY, pos.y);

            if (y2 - y1 < 0.02) return;
            this.handleRegionSelection(pageIdx, y1, y2);
        };

        wrapper.addEventListener('mousedown', onStart);
        wrapper.addEventListener('mousemove', onMove);
        wrapper.addEventListener('mouseup', onEnd);
        wrapper.addEventListener('touchstart', onStart, { passive: false });
        wrapper.addEventListener('touchmove', onMove, { passive: false });
        wrapper.addEventListener('touchend', onEnd);
    }

    handleRegionSelection(pageIdx, pageY1, pageY2) {
        const pageSystems = this.omrSystems.filter(s => s.pageIndex === pageIdx);
        if (pageSystems.length === 0) return;

        let bestSys = null;
        let bestOverlap = 0;

        for (const sys of pageSystems) {
            const overlapTop = Math.max(pageY1, sys.top);
            const overlapBot = Math.min(pageY2, sys.bottom);
            const overlap = Math.max(0, overlapBot - overlapTop);
            if (overlap > bestOverlap) {
                bestOverlap = overlap;
                bestSys = sys;
            }
        }

        if (!bestSys) return;

        const sysH = bestSys.bottom - bestSys.top;
        if (sysH <= 0) return;

        const relTop = Math.max(0, (pageY1 - bestSys.top) / sysH);
        const relBot = Math.min(1, (pageY2 - bestSys.top) / sysH);

        if (relBot - relTop < 0.02) return;

        this.showRegionPicker(relTop, relBot);
    }

    showRegionPicker(relTop, relBot) {
        // Check for overlap with an existing region
        let existing = null;
        for (const r of this.regions) {
            const oTop = Math.max(relTop, r.relTop);
            const oBot = Math.min(relBot, r.relBot);
            if (oBot - oTop > (relBot - relTop) * 0.5) {
                existing = r;
                break;
            }
        }

        const overlay = document.createElement('div');
        overlay.className = 'region-picker-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'region-picker-dialog';

        const title = existing ? 'Edit Instrument Region' : 'Assign Instrument to Region';

        let actionsHTML = '';
        if (existing) {
            actionsHTML = '<button class="btn btn-sm region-picker-delete">Remove</button>';
        }
        actionsHTML += '<button class="btn btn-outline btn-sm region-picker-cancel">Cancel</button>';
        actionsHTML += '<button class="btn btn-sm region-picker-confirm">Apply</button>';

        dialog.innerHTML =
            '<div class="region-picker-title">' + title + '</div>' +
            '<div class="region-picker-field">' +
            '<label>Name</label>' +
            '<input type="text" class="region-picker-name" value="' + (existing ? existing.name : 'Staff') + '" placeholder="e.g. Violin, Flute...">' +
            '</div>' +
            '<div class="region-picker-field">' +
            '<label>Instrument</label>' +
            '<select class="region-picker-instrument"></select>' +
            '</div>' +
            '<div class="region-picker-actions">' + actionsHTML + '</div>';

        const select = dialog.querySelector('.region-picker-instrument');
        const currentProgram = existing ? existing.program : 0;

        for (const cat of GM_CATEGORIES) {
            const group = document.createElement('optgroup');
            group.label = cat.name;
            for (let i = cat.start; i <= cat.end; i++) {
                const opt = document.createElement('option');
                opt.value = i;
                opt.textContent = GM_INSTRUMENTS[i].replace(/_/g, ' ');
                if (i === currentProgram) opt.selected = true;
                group.appendChild(opt);
            }
            select.appendChild(group);
        }

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        const nameInput = dialog.querySelector('.region-picker-name');
        nameInput.focus();
        nameInput.select();

        const colors = [
            '#2563eb', '#dc2626', '#16a34a', '#9333ea',
            '#ea580c', '#0891b2', '#be185d', '#4f46e5'
        ];

        const close = () => overlay.remove();

        dialog.querySelector('.region-picker-cancel').addEventListener('click', close);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

        dialog.querySelector('.region-picker-confirm').addEventListener('click', async () => {
            const program = parseInt(select.value);
            const name = nameInput.value.trim() || 'Staff';

            if (existing) {
                existing.program = program;
                existing.name = name;
                if (Math.abs(relTop - existing.relTop) > 0.05 || Math.abs(relBot - existing.relBot) > 0.05) {
                    existing.relTop = relTop;
                    existing.relBot = relBot;
                }
            } else {
                this.regions.push({
                    id: ++this.regionIdCounter,
                    relTop,
                    relBot,
                    program,
                    name,
                    color: colors[this.regions.length % colors.length]
                });
            }

            close();
            await this.applyRegionChanges();
        });

        const deleteBtn = dialog.querySelector('.region-picker-delete');
        if (deleteBtn) {
            deleteBtn.addEventListener('click', async () => {
                this.regions = this.regions.filter(r => r !== existing);
                close();
                await this.applyRegionChanges();
            });
        }
    }

    async applyRegionChanges() {
        const wasPlaying = this.isPlaying && !this.isPaused;
        const beat = this.engine.currentBeat;

        if (this.isPlaying) {
            this.engine.stop();
            this.isPlaying = false;
            this.isPaused = false;
        }

        this.rebuildPartsFromRegions();
        this.buildPDFTimeline();
        this.renderRegionOverlays();

        // Reload any new instruments
        await this.engine.init();
        const programs = new Set();
        for (const part of this.score.parts) {
            if (!part.isDrum) programs.add(part.program);
        }
        for (const prog of programs) {
            await this.engine.loadInstrument(prog);
        }

        // Re-render parts list
        this.partsContainer.innerHTML = '';
        this.mutedParts.clear();
        this.score.parts.forEach((part, index) => {
            this.buildPartItem(part, index);
        });

        if (wasPlaying) {
            this.isPlaying = true;
            this.updateTransportUI();
            await this.engine.play(this.getActiveScore(), beat);
        }
    }

    renderRegionOverlays() {
        const regionLayers = this.pdfPreview.querySelectorAll('.pdf-region-layer');
        regionLayers.forEach(layer => { layer.innerHTML = ''; });

        if (this.regions.length === 0 || this.omrSystems.length === 0) return;

        regionLayers.forEach((layer, pageIdx) => {
            const pageSystems = this.omrSystems.filter(s => s.pageIndex === pageIdx);

            for (const sys of pageSystems) {
                const sysH = sys.bottom - sys.top;
                if (sysH <= 0) continue;

                for (const region of this.regions) {
                    const band = document.createElement('div');
                    band.className = 'pdf-region-band';
                    const top = sys.top + region.relTop * sysH;
                    const height = (region.relBot - region.relTop) * sysH;
                    band.style.top = (top * 100) + '%';
                    band.style.height = (height * 100) + '%';
                    band.style.borderColor = region.color;
                    band.style.background = region.color + '0a';

                    const label = document.createElement('span');
                    label.className = 'pdf-region-label';
                    label.textContent = region.name;
                    label.style.color = region.color;
                    band.appendChild(label);

                    layer.appendChild(band);
                }
            }
        });
    }

    showPDFPreviewNoScore(result) {
        this.uploadSection.classList.add('hidden');
        this.playerSection.classList.remove('hidden');
        this.pdfPreview.classList.remove('hidden');
        this.pdfPreview.innerHTML = '';

        this.scoreTitle.textContent = this.fileName;
        this.scoreComposer.textContent = '';
        this.scoreInfo.textContent = result.numPages + ' page' + (result.numPages !== 1 ? 's' : '') + ' -- no notation detected';

        this.playBtn.disabled = true;
        this.pauseBtn.disabled = true;
        this.stopBtn.disabled = true;
        this.exportBtn.disabled = true;

        const notice = document.createElement('div');
        notice.className = 'pdf-notice';
        notice.innerHTML =
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<circle cx="12" cy="12" r="10"></circle>' +
            '<line x1="12" y1="8" x2="12" y2="12"></line>' +
            '<line x1="12" y1="16" x2="12.01" y2="16"></line>' +
            '</svg>' +
            '<span>Could not detect readable notation in this PDF. For best results use clean, high-contrast printed sheet music.</span>';
        this.pdfPreview.appendChild(notice);

        for (const canvas of result.pages) {
            const wrapper = document.createElement('div');
            wrapper.className = 'pdf-page';
            canvas.style.width = '100%';
            canvas.style.height = 'auto';
            wrapper.appendChild(canvas);
            this.pdfPreview.appendChild(wrapper);
        }
    }

    // -- Player UI --

    showPlayer() {
        this.uploadSection.classList.add('hidden');
        this.playerSection.classList.remove('hidden');

        this.playBtn.disabled = false;
        this.pauseBtn.disabled = false;
        this.stopBtn.disabled = false;
        this.exportBtn.disabled = false;

        this.scoreTitle.textContent = this.score.title || this.fileName;
        this.scoreComposer.textContent = this.score.composer || '';

        const totalNotes = this.score.parts.reduce((sum, p) => sum + p.notes.length, 0);
        const parts = this.score.parts.length;

        let infoText = parts + ' part' + (parts !== 1 ? 's' : '') + ' / ' + totalNotes + ' notes';
        if (this.score.timeSignatures.length > 0) {
            const ts = this.score.timeSignatures[0];
            infoText += ' / ' + ts.numerator + '/' + ts.denominator + ' time';
        }
        if (this.score.tempos.length > 0) {
            infoText += ' / ' + Math.round(this.score.tempos[0].bpm) + ' BPM';
        }
        this.scoreInfo.textContent = infoText;

        this.partsContainer.innerHTML = '';
        this.mutedParts.clear();

        this.score.parts.forEach((part, index) => {
            this.buildPartItem(part, index);
        });

        this.updateTransportUI();
    }

    buildPartItem(part, index) {
        const el = document.createElement('div');
        el.className = 'part-item';
        el.dataset.partIndex = index;

        const noteCount = part.notes.length;
        const color = part._color || '';

        el.innerHTML =
            '<button class="part-toggle active" data-index="' + index + '" title="Toggle mute">' +
            '<svg class="icon-sound" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>' +
            '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>' +
            '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>' +
            '</svg>' +
            '<svg class="icon-muted hidden" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>' +
            '<line x1="23" y1="9" x2="17" y2="15"></line>' +
            '<line x1="17" y1="9" x2="23" y2="15"></line>' +
            '</svg>' +
            '</button>' +
            (color ? '<span class="part-color-dot" style="background:' + color + '"></span>' : '') +
            '<span class="part-name">' + (part.name || 'Part') + '</span>' +
            '<span class="part-notes">' + noteCount + ' notes</span>';

        const select = this.buildInstrumentSelect(part.program, part.isDrum);
        select.dataset.index = index;
        const notesSpan = el.querySelector('.part-notes');
        el.insertBefore(select, notesSpan);

        const toggle = el.querySelector('.part-toggle');
        toggle.addEventListener('click', () => {
            this.togglePartMute(index, toggle);
        });

        select.addEventListener('change', (e) => {
            const newProgram = parseInt(e.target.value);
            if (this.isPDF && part._regionId) {
                const region = this.regions.find(r => r.id === part._regionId);
                if (region) region.program = newProgram;
            }
            this.changeInstrument(index, newProgram);
        });

        this.partsContainer.appendChild(el);
    }

    togglePartMute(index, btn) {
        if (this.mutedParts.has(index)) {
            this.mutedParts.delete(index);
            btn.classList.add('active');
            btn.querySelector('.icon-sound').classList.remove('hidden');
            btn.querySelector('.icon-muted').classList.add('hidden');
        } else {
            this.mutedParts.add(index);
            btn.classList.remove('active');
            btn.querySelector('.icon-sound').classList.add('hidden');
            btn.querySelector('.icon-muted').classList.remove('hidden');
        }

        if (this.isPlaying) {
            const beat = this.engine.currentBeat;
            this.engine.stop();
            this.engine.play(this.getActiveScore(), beat);
        }
    }

    getActiveScore() {
        if (this.mutedParts.size === 0) return this.score;
        return {
            ...this.score,
            parts: this.score.parts.filter((_, i) => !this.mutedParts.has(i))
        };
    }

    // -- Instrument picker --

    buildInstrumentSelect(currentProgram, isDrum) {
        const select = document.createElement('select');
        select.className = 'part-instrument-select';

        if (isDrum) {
            const opt = document.createElement('option');
            opt.textContent = 'Percussion';
            select.appendChild(opt);
            select.disabled = true;
            return select;
        }

        for (const cat of GM_CATEGORIES) {
            const group = document.createElement('optgroup');
            group.label = cat.name;
            for (let i = cat.start; i <= cat.end; i++) {
                const opt = document.createElement('option');
                opt.value = i;
                opt.textContent = GM_INSTRUMENTS[i].replace(/_/g, ' ');
                if (i === currentProgram) opt.selected = true;
                group.appendChild(opt);
            }
            select.appendChild(group);
        }

        return select;
    }

    async changeInstrument(index, newProgram) {
        const part = this.score.parts[index];
        if (part.isDrum || part.program === newProgram) return;

        part.program = newProgram;

        await this.engine.init();
        this.showLoading('Loading instrument...');
        await this.engine.loadInstrument(newProgram);
        this.hideLoading();

        if (this.isPlaying && !this.isPaused) {
            const beat = this.engine.currentBeat;
            this.engine.stop();
            this.isPlaying = true;
            this.updateTransportUI();
            try {
                await this.engine.play(this.getActiveScore(), beat);
            } catch (err) {
                this.isPlaying = false;
                this.updateTransportUI();
                this.showError('Playback failed: ' + (err.message || 'Unknown error'));
            }
        } else if (this.isPlaying && this.isPaused) {
            this.engine.stop();
            this.isPlaying = false;
            this.isPaused = false;
            this.updateTransportUI();
        }
    }

    // -- PDF playback overlay --

    buildPDFTimeline() {
        this.pdfTimeline = [];
        if (!this.score) return;

        for (const part of this.score.parts) {
            for (const note of part.notes) {
                if (note._pageIndex !== undefined && note._cx !== undefined) {
                    this.pdfTimeline.push({
                        beat: note.startBeat,
                        cx: note._cx,
                        pageIndex: note._pageIndex,
                        systemIdx: note._systemIdx !== undefined ? note._systemIdx : -1,
                        systemTop: note._systemTop || 0,
                        systemBottom: note._systemBottom || 1
                    });
                }
            }
        }

        this.pdfTimeline.sort((a, b) => a.beat - b.beat);

        // Deduplicate: keep one entry per beat, but never merge across systems
        if (this.pdfTimeline.length > 1) {
            const deduped = [this.pdfTimeline[0]];
            for (let i = 1; i < this.pdfTimeline.length; i++) {
                const prev = deduped[deduped.length - 1];
                const cur = this.pdfTimeline[i];
                const sameSys = cur.pageIndex === prev.pageIndex && cur.systemIdx === prev.systemIdx;
                if (!sameSys || cur.beat - prev.beat > 0.01) {
                    deduped.push(cur);
                }
            }
            this.pdfTimeline = deduped;
        }
    }

    findTimelinePosition(beat) {
        const tl = this.pdfTimeline;
        if (!tl || tl.length === 0) return null;

        if (beat <= tl[0].beat) return tl[0];
        if (beat >= tl[tl.length - 1].beat) return tl[tl.length - 1];

        let lo = 0, hi = tl.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (tl[mid].beat <= beat) lo = mid;
            else hi = mid - 1;
        }

        const a = tl[lo];

        // Only interpolate within the same page AND same system
        if (lo < tl.length - 1) {
            const b = tl[lo + 1];
            const sameSystem = a.pageIndex === b.pageIndex && a.systemIdx === b.systemIdx;

            if (sameSystem) {
                const t = (beat - a.beat) / (b.beat - a.beat);
                return {
                    beat,
                    cx: a.cx + t * (b.cx - a.cx),
                    pageIndex: a.pageIndex,
                    systemTop: a.systemTop,
                    systemBottom: a.systemBottom
                };
            }
        }

        // At a system or page boundary: snap to nearest entry
        if (lo < tl.length - 1) {
            const b = tl[lo + 1];
            const distA = beat - a.beat;
            const distB = b.beat - beat;
            return distB < distA ? b : a;
        }

        return a;
    }

    updatePDFCursor(beat) {
        if (!this.pdfCursors || this.pdfCursors.length === 0) return;

        const pos = this.findTimelinePosition(beat);

        for (let i = 0; i < this.pdfCursors.length; i++) {
            this.pdfCursors[i].classList.remove('active');
            if (this.pdfHighlights[i]) this.pdfHighlights[i].classList.remove('active');
        }

        if (!pos || !this.isPlaying) return;

        const pageIdx = pos.pageIndex;
        if (pageIdx >= this.pdfCursors.length) return;

        const cursor = this.pdfCursors[pageIdx];
        const highlight = this.pdfHighlights[pageIdx];

        const sysTop = pos.systemTop * 100;
        const sysHeight = (pos.systemBottom - pos.systemTop) * 100;
        const newLeft = pos.cx * 100;
        const newTop = sysTop;

        // Detect system jump: cursor top changed significantly or x jumped backwards
        const prevTop = parseFloat(cursor.style.top) || 0;
        const prevLeft = parseFloat(cursor.style.left) || 0;
        const jumped = Math.abs(newTop - prevTop) > 3 || (newLeft < prevLeft - 20);

        if (jumped) {
            // Snap without CSS transition
            cursor.style.transition = 'none';
            if (highlight) highlight.style.transition = 'none';
        }

        cursor.classList.add('active');
        cursor.style.left = newLeft + '%';
        cursor.style.top = newTop + '%';
        cursor.style.height = sysHeight + '%';

        if (highlight) {
            highlight.classList.add('active');
            highlight.style.top = sysTop + '%';
            highlight.style.height = sysHeight + '%';
        }

        if (jumped) {
            // Force reflow then restore transition
            cursor.offsetHeight;
            cursor.style.transition = '';
            if (highlight) {
                highlight.offsetHeight;
                highlight.style.transition = '';
            }
        }

        const wrapper = cursor.parentElement;
        if (wrapper && !this.isElementInViewport(wrapper)) {
            wrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }

    clearPDFCursor() {
        if (this.pdfCursors) {
            for (const c of this.pdfCursors) c.classList.remove('active');
        }
        if (this.pdfHighlights) {
            for (const h of this.pdfHighlights) h.classList.remove('active');
        }
    }

    isElementInViewport(el) {
        const rect = el.getBoundingClientRect();
        return rect.top >= -rect.height && rect.bottom <= window.innerHeight + rect.height;
    }

    // -- Transport --

    async play() {
        if (!this.score) return;

        if (this.isPaused) {
            this.engine.resume();
            this.isPaused = false;
            this.updateTransportUI();
            return;
        }

        this.isPlaying = true;
        this.isPaused = false;
        this.updateTransportUI();

        try {
            await this.engine.play(this.getActiveScore());
        } catch (err) {
            this.isPlaying = false;
            this.isPaused = false;
            this.updateTransportUI();
            this.showError('Playback failed: ' + (err.message || 'Unknown error'));
            console.error(err);
        }
    }

    togglePause() {
        if (!this.isPlaying) return;
        if (this.isPaused) {
            this.engine.resume();
            this.isPaused = false;
        } else {
            this.engine.pause();
            this.isPaused = true;
        }
        this.updateTransportUI();
    }

    stop() {
        this.engine.stop();
        this.isPlaying = false;
        this.isPaused = false;
        this.updateTransportUI();
        this.updateProgress(0, this.score ? this.score.totalDurationBeats : 1, 0, 1);
        this.clearPDFCursor();
    }

    async exportWAV() {
        if (!this.score) return;
        this.showLoading('Rendering audio...');
        try {
            const blob = await this.engine.exportWAV(this.getActiveScore());
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = (this.score.title || 'export').replace(/[^a-zA-Z0-9]/g, '_') + '.wav';
            a.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            this.showError('Export failed: ' + err.message);
        }
        this.hideLoading();
    }

    reset() {
        this.stop();
        this.score = null;
        this.fileName = '';
        this.isPDF = false;
        this.omrNotes = [];
        this.omrSystems = [];
        this.regions = [];
        this.regionIdCounter = 0;
        this.pdfHandler.destroy();
        this.mutedParts.clear();
        this.pdfCursors = [];
        this.pdfHighlights = [];
        this.pdfTimeline = [];

        this.playerSection.classList.add('hidden');
        this.pdfPreview.classList.add('hidden');
        this.pdfPreview.innerHTML = '';
        this.uploadSection.classList.remove('hidden');
        this.fileInput.value = '';
    }

    // -- UI updates --

    updateTransportUI() {
        if (this.isPlaying && !this.isPaused) {
            this.playBtn.classList.add('hidden');
            this.pauseBtn.classList.remove('hidden');
        } else {
            this.playBtn.classList.remove('hidden');
            this.pauseBtn.classList.add('hidden');
        }
    }

    updateProgress(beat, totalBeats, elapsed, totalTime) {
        const ratio = totalBeats > 0 ? beat / totalBeats : 0;
        this.progressBar.style.width = (ratio * 100) + '%';
        this.progressContainer.setAttribute('aria-valuenow', Math.round(ratio * 100));
        this.timeDisplay.textContent = formatTime(elapsed) + ' / ' + formatTime(totalTime);
        this.beatDisplay.textContent = 'Beat ' + Math.floor(beat) + ' / ' + Math.floor(totalBeats);
        this.updatePDFCursor(beat);
    }

    showLoading(text) {
        this.isLoading = true;
        this.loadingOverlay.classList.remove('hidden');
        this.loadingText.textContent = text || 'Loading...';
    }

    hideLoading() {
        this.isLoading = false;
        this.loadingOverlay.classList.add('hidden');
    }

    showError(message) {
        this.errorText.textContent = message;
        this.errorDisplay.classList.remove('hidden');
        setTimeout(() => {
            this.errorDisplay.classList.add('hidden');
        }, 8000);
    }
}

function formatTime(seconds) {
    if (!seconds || !isFinite(seconds)) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return m + ':' + s.toString().padStart(2, '0');
}

document.addEventListener('DOMContentLoaded', () => {
    new App();
});
