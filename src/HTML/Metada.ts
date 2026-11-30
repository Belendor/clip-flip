import { config } from "../config";
import HTML from "../HTML";
import State, { SectionId } from "../State";
import { VideoWithRelations } from "../types";
import VideoApi from "../VideoApi";
import User from "../User";

export default class Metadata {
    state: State;
    html: HTML;
    api: VideoApi;
    user?: User;
    metaDataEdit: { [key: number]: HTMLDivElement | null } = { 1: null, 2: null, 3: null, 4: null };
    metaData: { [key: number]: HTMLDivElement | null } = { 1: null, 2: null, 3: null, 4: null };
    metaVisible: { [key: number]: boolean | null } = { 1: null, 2: null, 3: null, 4: null };
    metaDataTabs: { [key: number]: HTMLDivElement | null } = { 1: null, 2: null, 3: null, 4: null };
    metaDataInputs: { [key: number]: HTMLDivElement[] | null } = { 1: [], 2: [], 3: [], 4: [] };
    modelBars: { [key: number]: HTMLDivElement | null } = { 1: null, 2: null, 3: null, 4: null };
    modelDividers: { [key: number]: HTMLDivElement | null } = { 1: null, 2: null, 3: null, 4: null };
    modelSelects: { [key: number]: HTMLSelectElement | null } = { 1: null, 2: null, 3: null, 4: null };
    modelEditContainers: { [key: number]: HTMLDivElement | null } = { 1: null, 2: null, 3: null, 4: null };
    onOpenModelPage?: (modelName: string) => void;
    uploadFormWrapper: HTMLDivElement | null = null;
    uploadTagSelect: HTMLSelectElement | null = null;
    private uploadToolbarButton: HTMLButtonElement | null = null;

    private readonly editIcon = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M12 20h9" stroke-linecap="round" stroke-linejoin="round"></path>
            <path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" stroke-linecap="round" stroke-linejoin="round"></path>
        </svg>`;
    private readonly doneIcon = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 9l6 6 6-6" />
        </svg>`;
    private readonly addTagIcon = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke-linecap="round"></path>
        </svg>`;
    private readonly shareIcon = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="18" cy="5" r="3"></circle>
            <circle cx="6" cy="12" r="3"></circle>
            <circle cx="18" cy="19" r="3"></circle>
            <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
            <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
        </svg>`;
    private readonly checkIcon = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12"></polyline>
        </svg>`;

    constructor(html: HTML, state: State, api: VideoApi, user?: User) {
        this.html = html;
        this.state = state;
        this.api = api;
        this.user = user;
        this.init();
    }

    async init() {
        this.metaVisible = {
            1: true,
            2: this.state.multiSection,
            3: this.state.multiSection,
            4: this.state.multiSection,
        };
        const allSections: SectionId[] = [1, 2, 3, 4];
        allSections.forEach((section) => {
            if (!this.state.multiSection && section !== 1) {
                const f = document.getElementById(`metaForm${section}`) as HTMLDivElement | null;
                if (f) {
                    f.className = "metadata-form hidden";
                    f.removeAttribute("style");
                    f.replaceChildren();
                }
                return;
            }
            const sectionElement = document.getElementById(`section-${section}`);
            if (!sectionElement) return;
            this.createMetadataForm(section);
        });
        this.html.updateMetadataButton(true);
    }

    private makeDraggable(element: HTMLElement, handle: HTMLElement) {
        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let initialLeft = 0;
        let initialTop = 0;

        const onPointerDown = (e: MouseEvent | TouchEvent) => {
            const target = e.target as HTMLElement;
            if (target.closest("button, input, select, textarea, .metadata-tab, a")) return;

            isDragging = true;
            handle.classList.add("is-dragging");
            const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
            const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

            startX = clientX;
            startY = clientY;

            const rect = element.getBoundingClientRect();
            initialLeft = rect.left;
            initialTop = rect.top;

            element.style.position = "fixed";
            element.style.zIndex = "40";
            element.style.left = `${initialLeft}px`;
            element.style.top = `${initialTop}px`;
            element.style.bottom = "auto";
            element.style.right = "auto";
            element.style.margin = "0";

            document.addEventListener("mousemove", onPointerMove);
            document.addEventListener("mouseup", onPointerUp);
            document.addEventListener("touchmove", onPointerMove, { passive: false });
            document.addEventListener("touchend", onPointerUp);
        };

        const onPointerMove = (e: MouseEvent | TouchEvent) => {
            if (!isDragging) return;
            if ("touches" in e) e.preventDefault();

            const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
            const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

            const deltaX = clientX - startX;
            const deltaY = clientY - startY;

            const maxLeft = Math.max(10, window.innerWidth - element.offsetWidth - 10);
            const maxTop = Math.max(10, window.innerHeight - element.offsetHeight - 10);

            const newLeft = Math.min(Math.max(10, initialLeft + deltaX), maxLeft);
            const newTop = Math.min(Math.max(10, initialTop + deltaY), maxTop);

            element.style.left = `${newLeft}px`;
            element.style.top = `${newTop}px`;
        };

        const onPointerUp = () => {
            if (!isDragging) return;
            isDragging = false;
            handle.classList.remove("is-dragging");
            document.removeEventListener("mousemove", onPointerMove);
            document.removeEventListener("mouseup", onPointerUp);
            document.removeEventListener("touchmove", onPointerMove);
            document.removeEventListener("touchend", onPointerUp);
        };

        handle.addEventListener("mousedown", onPointerDown);
        handle.addEventListener("touchstart", onPointerDown, { passive: true });
    }

    private createMetadataForm(section: SectionId): void {
        const form = document.getElementById(`metaForm${section}`) as HTMLDivElement | null;
        this.metaData[section] = form;
        if (!form) throw new Error("Metadata form not found");
        form.replaceChildren();

        // In multisection mode, render an ultra-compact tags-only overlay for each video
        if (this.state.multiSection) {
            form.className = "metadata-form compact-multisection";
            form.removeAttribute("style");
            this.setMetadataVisibility(form, Boolean(this.metaVisible[section]));

            const videoTagsWrapper = this.html.createDiv(
                `video-tags-wrapper-${section}`,
                "tag-container metadata-tag-list compact-tag-list"
            );
            form.appendChild(videoTagsWrapper);
            this.html.videoTagsContainers[section] = videoTagsWrapper;
            return;
        }

        form.className = "metadata-form";
        form.removeAttribute("style");

        if (!this.metaVisible[section] && this.metaVisible[section] == null) {
            throw Error("Visibility not found");
        }
        this.setMetadataVisibility(form, Boolean(this.metaVisible[section]));

        const dragHandle = document.createElement("div");
        dragHandle.className = "metadata-drag-handle";
        dragHandle.title = "Drag window to move";
        dragHandle.innerHTML = `<span class="drag-indicator"></span>`;
        this.makeDraggable(form, dragHandle);

        const topBar = document.createElement("div");
        topBar.className = "metadata-top-bar";

        const metaDataTabs = this.createMetadaTabs(section);

        const closeMetadataBtn = document.createElement("button");
        closeMetadataBtn.type = "button";
        closeMetadataBtn.className = "metadata-close-btn";
        closeMetadataBtn.innerHTML = "&times;";
        closeMetadataBtn.title = "Hide metadata";
        closeMetadataBtn.addEventListener("click", () => {
            this.state.advancedMode = false;
            this.metaVisible[section] = false;
            this.setMetadataVisibility(form, false);
            this.html.updateMetadataButton(false);
        });

        topBar.append(metaDataTabs, closeMetadataBtn);

        const divider1 = document.createElement("div");
        divider1.className = "metadata-divider";

        const metaDataBody = this.createMetadaBody(section, form);
        const metaDataEdit = this.createMetadaEdit(section);
        form.append(dragHandle, topBar, divider1, metaDataBody, metaDataEdit);

        const uploadFormWrapper = document.createElement("div");
        uploadFormWrapper.className = "upload-form hidden";
        uploadFormWrapper.style.minWidth = "16rem";

        const uploadDragHandle = document.createElement("div");
        uploadDragHandle.className = "metadata-drag-handle";
        uploadDragHandle.title = "Drag upload window";
        uploadDragHandle.innerHTML = `<span class="drag-indicator"></span>`;
        this.makeDraggable(uploadFormWrapper, uploadDragHandle);

        const closeUploadBtn = document.createElement("button");
        closeUploadBtn.type = "button";
        closeUploadBtn.className = "upload-close-btn";
        closeUploadBtn.setAttribute("aria-label", "Close upload window");
        closeUploadBtn.innerHTML = "&times;";
        closeUploadBtn.addEventListener("click", () => { this.setUploadFormVisibility(false); });

        let uploadMode: "url" | "file" = "url";

        const modeSelector = document.createElement("div");
        modeSelector.className = "flex items-center gap-1 mb-3 bg-black/40 p-1 rounded border border-white/10";
        modeSelector.innerHTML = `
            <button type="button" id="tab-mode-url" class="upload-mode-tab flex-1 py-1 text-xs font-semibold rounded transition-all bg-sky-500/20 text-sky-400 border border-sky-500/40" data-mode="url">
                🔗 RedGIFs Link
            </button>
            <button type="button" id="tab-mode-file" class="upload-mode-tab flex-1 py-1 text-xs font-semibold rounded transition-all text-gray-400 hover:text-white" data-mode="file">
                📁 File Upload
            </button>
        `;

        const uploadUrlInput = document.createElement("textarea");
        uploadUrlInput.placeholder = "Paste RedGIFs .m4s, .mp4, or watch link (e.g. https://media.redgifs.com/...m4s)";
        uploadUrlInput.rows = 2;
        uploadUrlInput.className = "upload-text-input block w-full mb-2 font-mono text-xs";

        const urlInfoBadge = document.createElement("div");
        urlInfoBadge.className = "text-[11px] text-sky-300 font-mono mb-2 hidden bg-sky-950/40 p-1.5 rounded border border-sky-500/30";

        const uploadTitleInput = document.createElement("input");
        uploadTitleInput.type = "text";
        uploadTitleInput.placeholder = "Clip title (optional)";
        uploadTitleInput.className = "upload-text-input block w-full mb-2";

        const submitUploadBtn = document.createElement("button");
        submitUploadBtn.type = "button";
        submitUploadBtn.textContent = "Download, Slice & Upload to Prod";
        submitUploadBtn.className = "upload-submit-btn";

        let isDuplicateUrl = false;

        let redgifsDebounce: any = null;
        uploadUrlInput.addEventListener("input", () => {
            const rawVal = uploadUrlInput.value.trim();
            if (!rawVal || !rawVal.includes("redgifs.com")) {
                urlInfoBadge.classList.add("hidden");
                urlInfoBadge.innerHTML = "";
                if (isDuplicateUrl) {
                    isDuplicateUrl = false;
                    submitUploadBtn.disabled = false;
                    submitUploadBtn.textContent = "Download, Slice & Upload to Prod";
                }
                return;
            }

            clearTimeout(redgifsDebounce);
            redgifsDebounce = setTimeout(async () => {
                const firstUrl = rawVal.split(/[\r\n,]+/)[0]?.trim();
                if (!firstUrl) return;

                urlInfoBadge.classList.remove("hidden");
                urlInfoBadge.className = "text-[11px] text-sky-300 font-mono mb-2 bg-sky-950/40 p-1.5 rounded border border-sky-500/30";
                urlInfoBadge.innerHTML = `<span class="animate-pulse">🔍 Inspecting RedGIFs link & checking duplicates...</span>`;

                try {
                    const res = await fetch(`${config.apiUrl}/redgifs-info?url=${encodeURIComponent(firstUrl)}`);
                    if (res.ok) {
                        const info = await res.json();
                        if (info.title && !uploadTitleInput.value.trim()) {
                            uploadTitleInput.value = info.title;
                        }

                        if (info.duplicate?.exists) {
                            isDuplicateUrl = true;
                            const locName = info.duplicate.inLocation === "NewVideo" ? "New (Pending Review)" : "Approved Library";
                            urlInfoBadge.className = "text-[11px] text-rose-300 font-mono mb-2 bg-rose-950/60 p-2 rounded border border-rose-500/50";
                            urlInfoBadge.innerHTML = `⚠️ <strong class="text-rose-200">Duplicate Detected:</strong> Already exists in <strong>${locName}</strong>!<br><span class="text-xs text-rose-300">Title: "${info.duplicate.title || info.title || "Untitled"}"</span>`;
                            submitUploadBtn.disabled = true;
                            submitUploadBtn.textContent = "⚠️ Already Uploaded (Duplicate)";
                        } else {
                            isDuplicateUrl = false;
                            submitUploadBtn.disabled = false;
                            submitUploadBtn.textContent = "Download, Slice & Upload to Prod";
                            if (info.uploader || info.title) {
                                urlInfoBadge.className = "text-[11px] text-sky-300 font-mono mb-2 bg-sky-950/40 p-1.5 rounded border border-sky-500/30";
                                urlInfoBadge.innerHTML = `👤 Uploader: <strong class="text-white">${info.uploader || "Unknown"}</strong> &nbsp;|&nbsp; ID: <strong class="text-white">${info.videoId || ""}</strong>`;
                            } else {
                                urlInfoBadge.classList.add("hidden");
                            }
                        }
                    } else {
                        urlInfoBadge.classList.add("hidden");
                    }
                } catch (_) {
                    urlInfoBadge.classList.add("hidden");
                }
            }, 400);
        });

        const fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = "video/mp4,video/webm,video/*";
        fileInput.multiple = true;
        fileInput.className = "upload-file-input hidden block w-full mb-2";

        const filePreviewBox = document.createElement("div");
        filePreviewBox.className = "upload-preview-box hidden";

        const updateNotice = () => {
            if (uploadMode === "url") {
                qualityNotice.innerHTML = `⚡ <strong>Link Import:</strong> Video is downloaded, sliced into 4s clips with FFmpeg, uploaded to production, and <strong>immediately deleted from your PC</strong>.`;
            } else if (config.isLocal) {
                qualityNotice.innerHTML = `💻 <strong>Local Processing:</strong> Videos of any length will be automatically sliced into 4s clips (or kept if 2s–5s) and uploaded directly to production.`;
            } else {
                qualityNotice.innerHTML = `⚠️ <strong>Quality rules:</strong> Clips must be <strong>2s–5s</strong> and max <strong>5 MB</strong>.`;
            }
        };

        const btnTabUrl = modeSelector.querySelector("#tab-mode-url") as HTMLButtonElement;
        const btnTabFile = modeSelector.querySelector("#tab-mode-file") as HTMLButtonElement;

        btnTabUrl?.addEventListener("click", () => {
            uploadMode = "url";
            btnTabUrl.className = "upload-mode-tab flex-1 py-1 text-xs font-semibold rounded transition-all bg-sky-500/20 text-sky-400 border border-sky-500/40";
            btnTabFile.className = "upload-mode-tab flex-1 py-1 text-xs font-semibold rounded transition-all text-gray-400 hover:text-white";
            uploadUrlInput.classList.remove("hidden");
            fileInput.classList.add("hidden");
            filePreviewBox.classList.add("hidden");
            if (isDuplicateUrl) {
                submitUploadBtn.disabled = true;
                submitUploadBtn.textContent = "⚠️ Already Uploaded (Duplicate)";
            } else {
                submitUploadBtn.disabled = false;
                submitUploadBtn.textContent = "Download, Slice & Upload to Prod";
            }
            updateNotice();
        });

        btnTabFile?.addEventListener("click", () => {
            uploadMode = "file";
            btnTabFile.className = "upload-mode-tab flex-1 py-1 text-xs font-semibold rounded transition-all bg-sky-500/20 text-sky-400 border border-sky-500/40";
            btnTabUrl.className = "upload-mode-tab flex-1 py-1 text-xs font-semibold rounded transition-all text-gray-400 hover:text-white";
            uploadUrlInput.classList.add("hidden");
            fileInput.classList.remove("hidden");
            if (fileInput.files?.length) filePreviewBox.classList.remove("hidden");
            submitUploadBtn.disabled = false;
            submitUploadBtn.textContent = "Upload";
            updateNotice();
        });

        const checkClipDuration = (file: File): Promise<number> => {
            return new Promise((resolve) => {
                const video = document.createElement("video");
                video.preload = "metadata";
                const url = URL.createObjectURL(file);
                video.onloadedmetadata = () => {
                    URL.revokeObjectURL(url);
                    resolve(video.duration || 0);
                };
                video.onerror = () => {
                    URL.revokeObjectURL(url);
                    resolve(0);
                };
                video.src = url;
            });
        };

        fileInput.addEventListener("change", async () => {
            const files = Array.from(fileInput.files || []);
            if (!files.length) {
                filePreviewBox.classList.add("hidden");
                filePreviewBox.innerHTML = "";
                return;
            }
            filePreviewBox.classList.remove("hidden");
            filePreviewBox.innerHTML = `<div class="text-[11px] text-gray-300 font-semibold mb-1">Selected Clips (${files.length}):</div>`;

            for (const f of files) {
                const item = document.createElement("div");
                const sizeMb = (f.size / (1024 * 1024)).toFixed(2);
                item.className = "upload-preview-item";
                item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="text-[10px] text-gray-400 font-mono">${sizeMb} MB...</span>`;
                filePreviewBox.appendChild(item);

                const dur = await checkClipDuration(f);

                if (!config.isLocal) {
                    const isTooHeavy = f.size > 5 * 1024 * 1024;
                    const isTooLong = dur > 5.05;
                    const isTooShort = dur > 0 && dur < 1.95;

                    if (isTooHeavy) {
                        item.className = "upload-preview-item is-invalid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="font-bold text-[10px]">⚠️ Too heavy (${sizeMb} MB)</span>`;
                    } else if (isTooLong) {
                        item.className = "upload-preview-item is-invalid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="font-bold text-[10px]">⚠️ Too long (${dur.toFixed(1)}s)</span>`;
                    } else if (isTooShort) {
                        item.className = "upload-preview-item is-invalid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="font-bold text-[10px]">⚠️ Too short (${dur.toFixed(1)}s)</span>`;
                    } else {
                        item.className = "upload-preview-item is-valid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="text-emerald-400 font-mono text-[10px]">✓ ${sizeMb} MB${dur > 0 ? ', ' + dur.toFixed(1) + 's' : ''}</span>`;
                    }
                } else {
                    if (dur > 0 && dur < 1.95) {
                        item.className = "upload-preview-item is-invalid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="font-bold text-[10px]">⚠️ Too short (${dur.toFixed(1)}s < 2s)</span>`;
                    } else if (dur >= 1.95 && dur <= 5.05) {
                        item.className = "upload-preview-item is-valid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="text-emerald-400 font-mono text-[10px]">✓ Single clip (${dur.toFixed(1)}s, ${sizeMb} MB)</span>`;
                    } else if (dur > 5.05) {
                        const count = Math.floor(dur / 4);
                        item.className = "upload-preview-item is-valid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="text-emerald-400 font-mono text-[10px]">✓ Slices into ~${count} clips (${dur.toFixed(0)}s, ${sizeMb} MB)</span>`;
                    } else {
                        item.className = "upload-preview-item is-valid";
                        item.innerHTML = `<span class="truncate max-w-[170px]" title="${f.name}">${f.name}</span><span class="text-emerald-400 font-mono text-[10px]">✓ ${sizeMb} MB (unprocessed)</span>`;
                    }
                }
            }
        });

        const uploadTagSelect = document.createElement("select");
        uploadTagSelect.className = "upload-tag-select block w-full mb-2";
        if (section === 1) { this.uploadTagSelect = uploadTagSelect; }

        const qualityNotice = document.createElement("div");
        qualityNotice.className = "text-[11px] text-amber-300/90 mb-3 p-2 bg-black/40 rounded border border-amber-500/20";
        if (config.isLocal) {
            qualityNotice.innerHTML = `💻 <strong>Local Processing:</strong> Videos of any length will be automatically sliced into 4s clips (or kept if 2s–5s) and uploaded directly to production.`;
        } else {
            qualityNotice.innerHTML = `⚠️ <strong>Quality rules:</strong> Clips must be <strong>2s–5s</strong> and max <strong>5 MB</strong>.`;
        }

        submitUploadBtn.addEventListener("click", async () => {
            if (!uploadTagSelect.value) {
                alert("Please select a tag for your video clip.");
                return;
            }

            if (uploadMode === "url") {
                const urlVal = uploadUrlInput.value.trim();
                if (!urlVal) {
                    alert("Please paste at least one video link (e.g. https://media.redgifs.com/...m4s).");
                    return;
                }

                submitUploadBtn.disabled = true;
                const originalText = submitUploadBtn.textContent;
                submitUploadBtn.textContent = "Downloading & Slicing with FFmpeg...";

                try {
                    const res = await this.api.uploadUrl({
                        url: urlVal,
                        title: uploadTitleInput.value.trim() || undefined,
                        tagId: uploadTagSelect.value,
                    });
                    alert(`✓ Success! Created ${res.clipsCreated || "new"} clips and uploaded to production!\n(Local temporary files automatically deleted)`);
                    uploadUrlInput.value = "";
                    uploadTitleInput.value = "";
                    this.setUploadFormVisibility(false);
                } catch (error) {
                    console.error("Link import failed", error);
                    alert(error instanceof Error ? error.message : "Failed to import video from link. Make sure local server is running (npm run server).");
                } finally {
                    submitUploadBtn.disabled = false;
                    submitUploadBtn.textContent = originalText;
                }
                return;
            }

            if (!fileInput.files?.length) {
                alert("Please select at least one video file to upload.");
                return;
            }

            // Validate file sizes and durations client-side for immediate clear feedback
            if (!config.isLocal) {
                for (const f of Array.from(fileInput.files)) {
                    if (f.size > 5 * 1024 * 1024) {
                        alert(`❌ Video is too heavy:\n"${f.name}" is ${(f.size / (1024 * 1024)).toFixed(2)} MB.\n\nMaximum allowed size on web is 5 MB.`);
                        return;
                    }

                    const dur = await checkClipDuration(f);
                    if (dur > 5.05) {
                        alert(`❌ Video is too long:\n"${f.name}" is ${dur.toFixed(1)}s.\n\nClips uploaded directly via web must be 5 seconds or shorter (allowed range: 2s–5s).`);
                        return;
                    }
                    if (dur > 0 && dur < 1.95) {
                        alert(`❌ Video is too short:\n"${f.name}" is ${dur.toFixed(1)}s.\n\nClips must be at least 2 seconds (allowed range: 2s–5s).`);
                        return;
                    }
                }
            } else {
                for (const f of Array.from(fileInput.files)) {
                    const dur = await checkClipDuration(f);
                    if (dur > 0 && dur < 1.95) {
                        alert(`❌ Video is too short:\n"${f.name}" is ${dur.toFixed(1)}s.\n\nVideos must be at least 2 seconds long.`);
                        return;
                    }
                }
            }

            submitUploadBtn.disabled = true;
            const originalText = submitUploadBtn.textContent;
            submitUploadBtn.textContent = config.isLocal ? "Slicing & Uploading to Prod..." : "Processing & Uploading to Prod...";
            const formData = new FormData();
            Array.from(fileInput.files).forEach((file) => formData.append("files", file));
            formData.append("title", uploadTitleInput.value.trim());
            formData.append("tagId", uploadTagSelect.value);

            const uId = this.user?.getId();
            if (uId) {
                formData.append("userId", String(uId));
            }

            try {
                await this.api.uploadVideo(formData);
                alert("Upload successful! Video processed and uploaded to production.");
                fileInput.value = "";
                uploadTitleInput.value = "";
                filePreviewBox.classList.add("hidden");
                filePreviewBox.innerHTML = "";
                this.setUploadFormVisibility(false);
            } catch (error) {
                console.error("Upload failed", error);
                const defaultMsg = config.isLocal
                    ? "Upload failed. Please ensure your local backend is running (npm run server) and ffmpeg is installed."
                    : "Upload failed. Please check that clips are between 2s-5s and max 5MB.";
                alert(error instanceof Error ? error.message : defaultMsg);
            } finally {
                submitUploadBtn.disabled = false;
                submitUploadBtn.textContent = originalText;
            }
        });

        uploadFormWrapper.append(
            uploadDragHandle,
            closeUploadBtn,
            modeSelector,
            uploadUrlInput,
            urlInfoBadge,
            fileInput,
            filePreviewBox,
            uploadTitleInput,
            uploadTagSelect,
            qualityNotice,
            submitUploadBtn
        );
        this.uploadFormWrapper = uploadFormWrapper;
        if (section === 1) { this.html.appRoot.appendChild(this.uploadFormWrapper); }
    }

    setUploadFormVisibility(visible: boolean) {
        if (!this.uploadFormWrapper) return;
        this.uploadFormWrapper.classList.toggle("hidden", !visible);
        this.uploadToolbarButton?.classList.toggle("is-active", visible);
    }

    createMetadaTabs(section: SectionId) {
        const tabsContainer = document.createElement("div");
        tabsContainer.className = "metadata-tabs";

        const createTab = (mode: "random" | "trending" | "lowest" | "liked" | "new", label: string) => {
            const tab = document.createElement("button");
            tab.type = "button";
            tab.className = `metadata-tab${this.state.state === mode && (mode !== "random" || this.state.randomized) ? " active" : ""}`;
            tab.dataset.mode = mode;
            tab.textContent = label;
            return tab;
        };

        const tabRandom = createTab("random", "Random");
        const tabTrending = createTab("trending", "Trending");
        const tabLiked = createTab("liked", "Liked");
        tabsContainer.append(tabRandom, tabTrending, tabLiked);

        // Admin-only: "Lowest Likes" tab
        const isAdmin = !!this.user?.currentUser?.isAdmin
            || (!this.user?.currentUser?.isGuest && this.user?.currentUser?.email?.toLowerCase() === "belendorrr@gmail.com")
            || (this.user?.currentUser && this.user.currentUser.username?.toLowerCase() === "admin")
            || (this.user?.currentUser && this.user.currentUser.username?.toLowerCase() === "belendor");

        if (isAdmin) {
            const tabLowest = createTab("lowest", "Oldest");
            tabsContainer.append(tabLowest);
        }

        // "New" tab is only visible when logged in!
        if (this.user?.currentUser && !this.user.currentUser.isGuest) {
            const tabNew = createTab("new", "New");
            tabsContainer.append(tabNew);
        }

        this.metaDataTabs[section] = tabsContainer;
        return tabsContainer;
    }

    createMetadaInput(section: SectionId) {
        const makeInput = (label: string, placeholder: string, key: keyof VideoWithRelations, readonly = false) => {
            const row = document.createElement("div");
            row.className = "metadata-field-row";

            const labelEl = document.createElement("label");
            labelEl.className = "metadata-field-label";
            labelEl.textContent = label;

            const input = document.createElement("input");
            input.type = "text";
            input.name = key;
            input.dataset.key = key;
            input.placeholder = placeholder;
            input.className = "input-fields metadata-edit-input";
            if (readonly) {
                input.readOnly = true;
                input.classList.add("input-readonly");
            }
            this.metaDataInputs[section]?.push(input);

            row.append(labelEl, input);
            return row;
        };

        const titleRow = makeInput("Title", "Video title", "title");

        // Models field row supporting multiple model chips and addition
        const modelRow = document.createElement("div");
        modelRow.className = "metadata-field-row metadata-models-field-row";
        const modelLabel = document.createElement("label");
        modelLabel.className = "metadata-field-label";
        modelLabel.textContent = "Models";

        const modelEditContainer = document.createElement("div");
        modelEditContainer.id = `metadata-models-edit-${section}`;
        modelEditContainer.className = "metadata-models-edit-wrapper";
        this.modelEditContainers[section] = modelEditContainer;

        modelRow.append(modelLabel, modelEditContainer);

        const studioRow = makeInput("Studio", "Studio name", "studio");
        const idRow = makeInput("Video ID", "id", "id", true);

        const fieldsWrapper = this.html.createDiv(`metadata-fields-${section}`, "metadata-fields");
        fieldsWrapper.append(titleRow, modelRow, studioRow, idRow);
        return fieldsWrapper;
    }

    renderModelEdit(
        section: SectionId,
        models: { name: string }[],
        onAddModel: (name: string) => void,
        onRemoveModel: (name: string) => void
    ) {
        const container = this.modelEditContainers[section];
        if (!container) return;
        container.innerHTML = "";

        const chipsContainer = document.createElement("div");
        chipsContainer.className = "metadata-model-chips";

        const safeModels = (models || []).filter((m) => m && m.name && m.name.trim().length > 0);

        if (safeModels.length === 0) {
            const noModelsSpan = document.createElement("span");
            noModelsSpan.className = "metadata-no-models-text";
            noModelsSpan.textContent = "No models assigned";
            chipsContainer.appendChild(noModelsSpan);
        } else {
            safeModels.forEach((m) => {
                const chip = document.createElement("div");
                chip.className = "metadata-model-chip";

                const nameSpan = document.createElement("span");
                nameSpan.textContent = `👤 ${m.name}`;

                const removeBtn = document.createElement("button");
                removeBtn.type = "button";
                removeBtn.className = "metadata-model-chip-remove";
                removeBtn.innerHTML = "&times;";
                removeBtn.title = `Remove model ${m.name}`;
                removeBtn.addEventListener("click", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveModel(m.name);
                });

                chip.append(nameSpan, removeBtn);
                chipsContainer.appendChild(chip);
            });
        }

        const addRow = document.createElement("div");
        addRow.className = "metadata-model-add-row";

        const select = document.createElement("select");
        select.className = "input-fields metadata-edit-input metadata-model-select";
        this.modelSelects[section] = select;

        const defaultOpt = document.createElement("option");
        defaultOpt.value = "";
        defaultOpt.textContent = "+ Add Model...";
        defaultOpt.selected = true;
        select.appendChild(defaultOpt);

        const customOpt = document.createElement("option");
        customOpt.value = "__custom__";
        customOpt.textContent = "+ Type new model name...";
        select.appendChild(customOpt);

        const existingNames = new Set(safeModels.map((m) => m.name.trim().toLowerCase()));

        this.state.allModels.forEach((m) => {
            if (!m.name || existingNames.has(m.name.trim().toLowerCase())) return;
            const opt = document.createElement("option");
            opt.value = m.name;
            opt.textContent = m.videoCount != null ? `${m.name} (${m.videoCount})` : m.name;
            select.appendChild(opt);
        });

        select.addEventListener("change", (e) => {
            e.preventDefault();
            const val = select.value;
            if (!val) return;
            if (val === "__custom__") {
                select.value = "";
                const customName = prompt("Enter model name to add to this clip:");
                if (customName && customName.trim().length > 0) {
                    onAddModel(customName.trim());
                }
            } else {
                select.value = "";
                onAddModel(val);
            }
        });

        addRow.appendChild(select);
        container.append(chipsContainer, addRow);
    }

    populateModelSelects(_selectedModelName?: string) {
        // Compatibility no-op
    }

    async populateUploadTagSelect() {
        if (!this.uploadTagSelect) return;
        await this.state.tagsPromise;
        this.uploadTagSelect.innerHTML = "";

        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "— Select a Tag —";
        placeholder.disabled = true;
        placeholder.selected = true;
        this.uploadTagSelect.appendChild(placeholder);

        this.state.allTags.forEach((tag) => {
            if (tag.id == null) return;
            const option = document.createElement("option");
            option.value = String(tag.id);
            option.textContent = tag.title || `Tag #${tag.id}`;
            this.uploadTagSelect?.appendChild(option);
        });
    }

    createMetadaEdit(section: SectionId) {
        const editorPanel = this.html.createDiv(`metadata-editor-${section}`, "metadata-editor hidden");
        const editorActions = this.html.createDiv(`metadata-actions-${section}`, "metadata-actions");
        const metaDataInput = this.createMetadaInput(section);
        editorPanel.append(editorActions, metaDataInput);
        this.metaDataEdit[section] = editorPanel;
        return editorPanel;
    }

    createMetadaBody(section: SectionId, form: HTMLElement) {
        const editToggleBtn = document.createElement("button");
        editToggleBtn.type = "button";
        editToggleBtn.className = `edit-toggle metadata-edit-btn ${this.state.multiSection ? "hidden" : ""}`;
        editToggleBtn.innerHTML = `${this.editIcon}<span>Edit</span>`;
        editToggleBtn.title = "Edit metadata";

        const toggleEditMode = () => {
            const nextAdvancedMode = !this.state.advancedMode;
            this.state.advancedMode = nextAdvancedMode;
            this.metaDataEdit[section]?.classList.toggle("hidden", !nextAdvancedMode);
            document.querySelectorAll<HTMLElement>(".tag-delete").forEach((button) => {
                button.classList.toggle("hidden", !nextAdvancedMode);
            });
            document.querySelectorAll<HTMLElement>(".add-tag-pill").forEach((el) => el.classList.toggle("hidden", !nextAdvancedMode));
            editToggleBtn.innerHTML = nextAdvancedMode
                ? `${this.doneIcon}<span>Done</span>`
                : `${this.editIcon}<span>Edit</span>`;
            editToggleBtn.title = nextAdvancedMode ? "Return to view mode" : "Edit metadata";
        };

        editToggleBtn.addEventListener("click", toggleEditMode);

        const videoTagsContainer = this.html.createDiv(`video-tags-${section}`, "metadata-tags-panel");
        const videoTagsWrapper = this.html.createDiv(`video-tags-wrapper-${section}`, "tag-container metadata-tag-list");
        const modelBar = this.html.createDiv(`video-models-${section}`, "metadata-model-bar hidden");
        this.modelBars[section] = modelBar;

        const modelDivider = document.createElement("div");
        modelDivider.id = `model-divider-${section}`;
        modelDivider.className = "metadata-divider hidden";
        this.modelDividers[section] = modelDivider;

        if (this.state.state === "new") {
            const middleRow = document.createElement("div");
            middleRow.className = "metadata-middle-row";

            const clipActions = document.createElement("div");
            clipActions.className = "clip-actions";
            editToggleBtn.classList.add("hidden");

            const addClipBtn = document.createElement("button");
            addClipBtn.type = "button";
            addClipBtn.className = "clip-action-btn add-clip-btn";
            addClipBtn.innerHTML = `<span>Approve</span>`;
            addClipBtn.title = "Approve clip";

            const removeClipBtn = document.createElement("button");
            removeClipBtn.type = "button";
            removeClipBtn.className = "clip-action-btn remove-clip-btn";
            removeClipBtn.innerHTML = `<span>Delete</span>`;
            removeClipBtn.title = "Delete clip";

            clipActions.append(addClipBtn, removeClipBtn);
            middleRow.append(clipActions);

            const divider2 = document.createElement("div");
            divider2.className = "metadata-divider";

            videoTagsContainer.append(middleRow, divider2, modelBar, modelDivider, videoTagsWrapper);
        } else {
            editToggleBtn.classList.remove("hidden");

            const middleRow = document.createElement("div");
            middleRow.className = "metadata-middle-row";

            const actionGroup = document.createElement("div");
            actionGroup.className = "metadata-action-group";

            const favoriteBtn = document.createElement("button");
            favoriteBtn.type = "button";
            favoriteBtn.className = "reaction-btn favorite-btn";
            favoriteBtn.innerHTML = `<span class="favorite-heart">♡</span><span class="favorite-count">0</span>`;
            favoriteBtn.title = "Favorite";

            const shareBtn = document.createElement("button");
            shareBtn.type = "button";
            shareBtn.className = "share-watch-btn";
            shareBtn.innerHTML = `${this.shareIcon}<span>Share</span>`;
            shareBtn.title = "Share video";
            let copyTimeout: any = null;
            shareBtn.addEventListener("click", async () => {
                const curId = this.state.positions[section];
                if (!curId) return;
                const url = `https://clip-flip.com/watch/${curId}`;

                // Mobile native share sheet if supported
                const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
                if (isMobile && typeof navigator.share === "function") {
                    try {
                        await navigator.share({
                            title: document.title || "ClipFlip",
                            url: url,
                        });
                        return;
                    } catch (err: any) {
                        if (err?.name === "AbortError") return;
                    }
                }

                const triggerCopied = () => {
                    shareBtn.classList.add("copied");
                    shareBtn.innerHTML = `${this.checkIcon}<span>Copied!</span>`;
                    if (copyTimeout) clearTimeout(copyTimeout);
                    copyTimeout = setTimeout(() => {
                        shareBtn.classList.remove("copied");
                        shareBtn.innerHTML = `${this.shareIcon}<span>Share</span>`;
                    }, 2000);
                };

                if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(url).then(triggerCopied).catch(() => {
                        prompt("Copy watch link:", url);
                    });
                } else {
                    prompt("Copy watch link:", url);
                }
            });

            // Share first, then edit, then favorite (last one to the right)
            actionGroup.append(shareBtn, editToggleBtn, favoriteBtn);
            middleRow.append(actionGroup);

            const divider2 = document.createElement("div");
            divider2.className = "metadata-divider";

            videoTagsContainer.append(middleRow, divider2, modelBar, modelDivider, videoTagsWrapper);
        }

        const suggestedBox = document.createElement("div");
        suggestedBox.id = `suggested-tags-box-${section}`;
        suggestedBox.className = "suggested-tags-box hidden";

        const suggestedDivider = document.createElement("div");
        suggestedDivider.className = "metadata-divider";

        const suggestedHeader = document.createElement("div");
        suggestedHeader.className = "suggested-tags-header";
        suggestedHeader.innerHTML = `
            <span class="suggested-tags-title">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
                    <line x1="7" y1="7" x2="7.01" y2="7"></line>
                </svg>
                Suggested from scene
            </span>
        `;

        const suggestedWrapper = this.html.createDiv(`suggested-tags-wrapper-${section}`, "tag-container suggested-tag-list");
        suggestedBox.append(suggestedDivider, suggestedHeader, suggestedWrapper);
        videoTagsContainer.append(suggestedBox);

        this.html.videoTagsContainers[section] = videoTagsWrapper;
        this.html.suggestedTagsBoxes[section] = suggestedBox;
        this.html.suggestedTagsContainers[section] = suggestedWrapper;
        return videoTagsContainer;
    }

    createMetadaEditTags(section: SectionId) {
        const tagButtonWrapper = this.html.createDiv(`tag-button-wrapper-${section}`, "relative inline-block");
        return tagButtonWrapper;
    }

    setMetadataVisibility(form: HTMLElement, visibility: boolean) {
        if (visibility) {
            form.classList.remove("hidden");
        } else {
            form.classList.add("hidden");
        }
    }
}
