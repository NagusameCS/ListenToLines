/**
 * ListenToLines - Main Application Controller
 * Orchestrates file loading, parsing, playback, and UI updates.
 */

import { parseMusicXML } from './musicxml-parser.js';
import { parseMIDI } from './midi-parser.js';
import { AudioEngine } from './audio-engine.js';
import { PDFHandler } from './pdf-handler.js';
import { GM_INSTRUMENTS } from './constants.js';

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

        this.initDOM();
        this.initEvents();
    }

    // ── DOM references ──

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

    // ── Event binding ──

    initEvents() {
        // File input
        this.browseBtn.addEventListener('click', () => this.fileInput.click());
        this.fileInput.addEventListener('change', (e) => this.handleFiles(e.target.files));

        // Drag and drop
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

        // Transport controls
        this.playBtn.addEventListener('click', () => this.play());
        this.pauseBtn.addEventListener('click', () => this.togglePause());
        this.stopBtn.addEventListener('click', () => this.stop());
        this.exportBtn.addEventListener('click', () => this.exportWAV());
        this.newFileBtn.addEventListener('click', () => this.reset());

        // Progress bar click to seek
        this.progressContainer.addEventListener('click', (e) => {
            if (!this.score) return;
            const rect = this.progressContainer.getBoundingClientRect();
            const ratio = (e.clientX - rect.left) / rect.width;
            const beat = ratio * this.score.totalDurationBeats;
            this.engine.seekTo(beat);
        });

        // Volume
        this.volumeSlider.addEventListener('input', (e) => {
            this.engine.setVolume(parseFloat(e.target.value));
        });

        // Tempo
        this.tempoSlider.addEventListener('input', (e) => {
            const rate = parseFloat(e.target.value);
            this.engine.setPlaybackRate(rate);
            this.tempoValue.textContent = `${Math.round(rate * 100)}%`;
        });

        // Error close
        this.errorClose.addEventListener('click', () => {
            this.errorDisplay.classList.add('hidden');
        });

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT') return;
            if (e.code === 'Space') {
                e.preventDefault();
                if (this.isPlaying) this.togglePause();
                else this.play();
            } else if (e.code === 'Escape') {
                this.stop();
            }
        });

        // Audio engine callbacks
        this.engine.onProgress = (beat, totalBeats, elapsed, totalTime) => {
            this.updateProgress(beat, totalBeats, elapsed, totalTime);
        };
        this.engine.onEnd = () => {
            this.isPlaying = false;
            this.isPaused = false;
            this.updateTransportUI();
        };
    }

    // ── File handling ──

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
                await this.handleMIDI(buffer);
            } else if (ext === 'xml' || ext === 'musicxml' || ext === 'mxl') {
                await this.handleMusicXML(buffer, ext);
            } else {
                // Try to detect by content
                const bytes = new Uint8Array(buffer.slice(0, 4));
                if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
                    // ZIP (could be MXL)
                    await this.handleMusicXML(buffer, 'mxl');
                } else if (bytes[0] === 0x4D && bytes[1] === 0x54) {
                    // MThd - MIDI
                    await this.handleMIDI(buffer);
                } else if (bytes[0] === 0x25 && bytes[1] === 0x50) {
                    // %PDF
                    await this.handlePDF(buffer);
                } else {
                    // Try as XML text
                    const text = new TextDecoder().decode(buffer);
                    if (text.includes('<score-partwise') || text.includes('<score-timewise')) {
                        await this.handleMusicXML(text, 'xml');
                    } else {
                        throw new Error(`Unsupported file type: .${ext}`);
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
        this.showLoading('Processing PDF...');
        const result = await this.pdfHandler.load(buffer, (msg) => this.showLoading(msg));

        if (result.type === 'musicxml') {
            this.showLoading('Parsing embedded MusicXML...');
            this.score = await parseMusicXML(result.data);
            this.showLoading('Loading instruments...');
            await this.preparePlayback();
        } else if (result.type === 'omr-score' && result.score) {
            // OMR succeeded -- set score and show player with PDF preview
            this.score = result.score;
            this.showLoading('Loading instruments...');
            await this.preparePlayback();
            this.showPDFPages(result.pages);
        } else {
            // OMR found nothing recognizable -- show pages with a notice
            this.hideLoading();
            this.showPDFPreviewNoScore(result);
        }
    }

    async preparePlayback() {
        if (!this.score || this.score.parts.length === 0) {
            throw new Error('No playable parts found in the file');
        }

        await this.engine.init();

        // Pre-load instruments
        const programs = new Set();
        let needPerc = false;
        for (const part of this.score.parts) {
            if (part.isDrum) needPerc = true;
            else programs.add(part.program);
        }

        let loaded = 0;
        const total = programs.size + (needPerc ? 1 : 0);

        for (const prog of programs) {
            this.showLoading(`Loading instruments (${loaded + 1}/${total})...`);
            await this.engine.loadInstrument(prog);
            loaded++;
        }
        if (needPerc) {
            this.showLoading(`Loading percussion...`);
            await this.engine.loadPercussion();
        }

        this.hideLoading();
        this.showPlayer();
    }

    // ── PDF Preview ──

    showPDFPages(pages) {
        // Show rendered pages below the player controls
        if (!pages || pages.length === 0) return;
        this.pdfPreview.classList.remove('hidden');
        this.pdfPreview.innerHTML = '';

        for (const canvas of pages) {
            const wrapper = document.createElement('div');
            wrapper.className = 'pdf-page';
            canvas.style.width = '100%';
            canvas.style.height = 'auto';
            wrapper.appendChild(canvas);
            this.pdfPreview.appendChild(wrapper);
        }
    }

    showPDFPreviewNoScore(result) {
        this.uploadSection.classList.add('hidden');
        this.playerSection.classList.remove('hidden');
        this.pdfPreview.classList.remove('hidden');
        this.pdfPreview.innerHTML = '';

        this.scoreTitle.textContent = this.fileName;
        this.scoreComposer.textContent = '';
        this.scoreInfo.textContent = `${result.numPages} page${result.numPages !== 1 ? 's' : ''} -- no notation detected`;

        this.playBtn.disabled = true;
        this.pauseBtn.disabled = true;
        this.stopBtn.disabled = true;
        this.exportBtn.disabled = true;

        const notice = document.createElement('div');
        notice.className = 'pdf-notice';
        notice.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="12" y1="8" x2="12" y2="12"></line>
                <line x1="12" y1="16" x2="12.01" y2="16"></line>
            </svg>
            <span>Could not detect readable notation in this PDF. For best results use clean, high-contrast printed sheet music. Handwritten or low-resolution scans may not be recognized.</span>
        `;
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

    // ── Player UI ──

    showPlayer() {
        this.uploadSection.classList.add('hidden');
        this.playerSection.classList.remove('hidden');
        // Don't hide pdfPreview here -- it may have been populated by showPDFPages

        this.playBtn.disabled = false;
        this.pauseBtn.disabled = false;
        this.stopBtn.disabled = false;
        this.exportBtn.disabled = false;

        this.scoreTitle.textContent = this.score.title || this.fileName;
        this.scoreComposer.textContent = this.score.composer || '';

        // Score info
        const totalNotes = this.score.parts.reduce((sum, p) => sum + p.notes.length, 0);
        const parts = this.score.parts.length;

        let infoText = `${parts} part${parts !== 1 ? 's' : ''} / ${totalNotes} notes`;
        if (this.score.timeSignatures.length > 0) {
            const ts = this.score.timeSignatures[0];
            infoText += ` / ${ts.numerator}/${ts.denominator} time`;
        }
        if (this.score.tempos.length > 0) {
            infoText += ` / ${Math.round(this.score.tempos[0].bpm)} BPM`;
        }
        this.scoreInfo.textContent = infoText;

        // Build parts list
        this.partsContainer.innerHTML = '';
        this.mutedParts.clear();

        this.score.parts.forEach((part, index) => {
            const el = document.createElement('div');
            el.className = 'part-item';

            const instrumentName = part.isDrum ? 'Percussion' :
                (GM_INSTRUMENTS[part.program] || 'Unknown').replace(/_/g, ' ');

            el.innerHTML = `
                <button class="part-toggle active" data-index="${index}" title="Toggle mute">
                    <svg class="icon-sound" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                        <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
                        <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                    </svg>
                    <svg class="icon-muted hidden" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                        <line x1="23" y1="9" x2="17" y2="15"></line>
                        <line x1="17" y1="9" x2="23" y2="15"></line>
                    </svg>
                </button>
                <span class="part-name">${part.name || instrumentName}</span>
                <span class="part-instrument">${instrumentName}</span>
                <span class="part-notes">${part.notes.length} notes</span>
            `;

            const toggle = el.querySelector('.part-toggle');
            toggle.addEventListener('click', () => {
                this.togglePartMute(index, toggle);
            });

            this.partsContainer.appendChild(el);
        });

        this.updateTransportUI();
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

        // Rebuild score without muted parts and replay if playing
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

    // ── Transport ──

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
        this.updateProgress(0, this.score?.totalDurationBeats || 1, 0, 1);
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
        this.pdfHandler.destroy();
        this.mutedParts.clear();

        this.playerSection.classList.add('hidden');
        this.pdfPreview.classList.add('hidden');
        this.pdfPreview.innerHTML = '';
        this.uploadSection.classList.remove('hidden');

        this.fileInput.value = '';
    }

    // ── UI updates ──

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
        this.progressBar.style.width = `${ratio * 100}%`;
        this.progressContainer.setAttribute('aria-valuenow', Math.round(ratio * 100));
        this.timeDisplay.textContent = `${formatTime(elapsed)} / ${formatTime(totalTime)}`;
        this.beatDisplay.textContent = `Beat ${Math.floor(beat)} / ${Math.floor(totalBeats)}`;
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
    return `${m}:${s.toString().padStart(2, '0')}`;
}

// ── Initialize ──
document.addEventListener('DOMContentLoaded', () => {
    new App();
});
