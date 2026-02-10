/**
 * PDF Handler
 * Uses Audiveris (OMR via a local WASM approach is not yet viable at browser-level)
 * so instead we use a practical approach:
 * 
 * 1. Renders PDF pages to canvas using PDF.js
 * 2. Attempts to extract embedded MusicXML metadata
 * 3. Shows rendered pages for visual reference
 * 4. Provides integration hooks for future OMR
 * 
 * Also supports direct image-based sheet music files.
 */

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs';

let pdfjsLib = null;

async function loadPDFJS() {
    if (pdfjsLib) return pdfjsLib;
    pdfjsLib = await import(PDFJS_CDN);
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    return pdfjsLib;
}

export class PDFHandler {
    constructor() {
        this.pages = [];
        this.pdf = null;
        this.metadata = null;
    }

    /**
     * Load a PDF file (ArrayBuffer)
     * Returns rendered pages and any extractable music data
     */
    async load(arrayBuffer) {
        const pdfjs = await loadPDFJS();

        const loadingTask = pdfjs.getDocument({
            data: arrayBuffer,
            cMapUrl: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/cmaps/',
            cMapPacked: true
        });

        this.pdf = await loadingTask.promise;
        this.metadata = await this.pdf.getMetadata().catch(() => null);

        // Check for embedded MusicXML attachments
        const musicXml = await this.extractEmbeddedMusicXML();
        if (musicXml) {
            return { type: 'musicxml', data: musicXml };
        }

        // Check for embedded text that might be LilyPond or ABC notation
        const textContent = await this.extractText();

        // Render all pages as images for display
        const renderedPages = [];
        for (let i = 1; i <= this.pdf.numPages; i++) {
            const canvas = await this.renderPage(i);
            renderedPages.push(canvas);
        }

        this.pages = renderedPages;

        return {
            type: 'pdf-rendered',
            pages: renderedPages,
            numPages: this.pdf.numPages,
            text: textContent,
            metadata: this.metadata
        };
    }

    /**
     * Render a single PDF page to a canvas element
     */
    async renderPage(pageNumber, scale = 2.0) {
        const page = await this.pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;

        const ctx = canvas.getContext('2d');
        await page.render({
            canvasContext: ctx,
            viewport
        }).promise;

        return canvas;
    }

    /**
     * Try to extract embedded MusicXML from the PDF
     */
    async extractEmbeddedMusicXML() {
        try {
            // Check PDF attachments
            const attachments = await this.pdf.getAttachments();
            if (attachments) {
                for (const [name, attachment] of Object.entries(attachments)) {
                    if (name.endsWith('.xml') || name.endsWith('.musicxml') || name.endsWith('.mxl')) {
                        return new TextDecoder().decode(attachment.content);
                    }
                }
            }
        } catch (e) {
            // No attachments
        }

        try {
            // Check metadata for music data
            const metadata = await this.pdf.getMetadata();
            if (metadata && metadata.info) {
                const custom = metadata.info.Custom;
                if (custom && custom.MusicXML) {
                    return custom.MusicXML;
                }
            }
        } catch (e) {
            // No metadata
        }

        return null;
    }

    /**
     * Extract all text content from the PDF
     */
    async extractText() {
        const texts = [];
        for (let i = 1; i <= Math.min(this.pdf.numPages, 5); i++) {
            try {
                const page = await this.pdf.getPage(i);
                const content = await page.getTextContent();
                const pageText = content.items.map(item => item.str).join(' ');
                texts.push(pageText);
            } catch (e) {
                // Skip pages that fail
            }
        }
        return texts.join('\n');
    }

    /**
     * Get page count
     */
    getPageCount() {
        return this.pdf ? this.pdf.numPages : 0;
    }

    /**
     * Destroy and clean up
     */
    destroy() {
        if (this.pdf) {
            this.pdf.destroy();
            this.pdf = null;
        }
        this.pages = [];
        this.metadata = null;
    }
}
