import State, { type SectionId, PlayerIndex } from "./State";
import HTML from "./HTML";
import { config } from "./config";
import VideoApi from "./VideoApi";
import type { Tag, Video, VideoWithRelations, UpdateVideoPayload, NewVideo } from "./types";
import User from "./User";
import { isNsfwAccepted, showNsfwModal } from "./NsfwModal";
import ModelPage from "./ModelPage";
import TagPage from "./TagPage";

type SectionSwapState = Record<SectionId, boolean>;

class Players {
    private readonly metadataCache = new Map<number, Promise<VideoWithRelations | NewVideo | null>>();
    private readonly pendingSwap: SectionSwapState = { 1: false, 2: false, 3: false, 4: false };
    private readonly pendingSuggestedTags = new Map<SectionId, Set<string>>();
    private readonly lastPopulatedVideoId = new Map<SectionId, number>();
    private isSwitchingMode = false;
    private modelPage?: ModelPage;
    private tagPage?: TagPage;

    private loadRevision = 0;
    private sectionLoadRevision: Record<SectionId, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
    private focusedSection: SectionId = 1;
    private muted = true;
    private volume = 0.5;
    private searchAbortController: AbortController | null = null;
    private isTogglingPlay = false;

    constructor(
        private readonly state: State,
        private readonly html: HTML,
        private readonly api: VideoApi,
        private readonly user: User,
    ) {
        try {
            const savedVol = localStorage.getItem("clipflip_volume");
            if (savedVol !== null) this.volume = Math.max(0, Math.min(1, parseFloat(savedVol)));
        } catch (_) {}
        this.muted = true;
        this.state.onEmptyPlays = () => this.showNoVideosBox();
        this.user.init();
    }

    showLoader(text?: string) {
        const loader = document.getElementById("video-loader");
        if (loader) {
            if (text) {
                const textEl = loader.querySelector(".video-loader-text");
                if (textEl) textEl.textContent = text;
            } else {
                const textEl = loader.querySelector(".video-loader-text");
                if (textEl && !textEl.textContent) textEl.textContent = "Loading videos...";
            }
            loader.classList.remove("hidden");
        }
    }

    hideLoader() {
        document.getElementById("video-loader")?.classList.add("hidden");
    }

    async init() {
        this.html.metadata.onOpenModelPage = (name) => this.openModelPage(name);
        void this.state.modelsPromise?.then(() => this.html.metadata.populateModelSelects());
        this.attachEventListeners();
        this.updateUploadButtonState();
        this.attachMetadataTabListeners();
        this.user.onAuthChange = async (user) => {
            this.updateUploadButtonState();
            if (user?.blacklist && Array.isArray(user.blacklist)) {
                this.state.setBlacklistTags(user.blacklist);
            }
            const isAdmin = !!user?.isAdmin || (!user?.isGuest && user?.email?.toLowerCase() === "belendorrr@gmail.com");
            if (!user && (this.state.state === "new" || this.state.state === "liked")) {
                await this.switchMode("trending");
                return;
            }
            if (this.state.state === "lowest" && !isAdmin) {
                await this.switchMode("trending");
                return;
            }
            this.html.metadata.init();
            this.attachMetadataTabListeners();
        };

        const watchMatch = window.location.pathname.match(/^\/watch\/(\d+)/i);
        const urlParams = new URLSearchParams(window.location.search);
        const urlIdRaw = watchMatch ? watchMatch[1] : urlParams.get("id");
        const hasUrlId = !!(urlIdRaw && !isNaN(parseInt(urlIdRaw, 10)));

        const hasCache = await this.state.cacheInitPromise;

        if (hasUrlId) {
            const urlId = parseInt(urlIdRaw!, 10);
            this.state.state = "random";
            this.state.randomized = false;
            this.state.positions = { 1: urlId, 2: urlId, 3: urlId, 4: urlId };
            this.html.metadata.init();
            this.attachMetadataTabListeners();
            await this.state.taggedVideosPromise;
            this.state.positions = { 1: urlId, 2: urlId, 3: urlId, 4: urlId };
            this.state.randomized = false;
            await this.loadVideos(false);
            return;
        }

        if (this.state.state === "liked" && !this.user.currentUser) {
            this.state.state = "trending";
            try { localStorage.setItem("clipflip_mode", "trending"); } catch (_) {}
            this.html.metadata.init();
            this.attachMetadataTabListeners();
        }

        const isAdmin = !!this.user.currentUser?.isAdmin || (!this.user.currentUser?.isGuest && this.user.currentUser?.email?.toLowerCase() === "belendorrr@gmail.com");
        if (this.state.state === "lowest" && !isAdmin) {
            this.state.state = "trending";
            try { localStorage.setItem("clipflip_mode", "trending"); } catch (_) {}
            this.html.metadata.init();
            this.attachMetadataTabListeners();
        }

        if (this.state.state === "trending") {
            this.showLoader("Loading trending videos...");
            this.state.randomized = false;
            await this.state.fetchTrendingVideos();
        } else if (this.state.state === "lowest") {
            this.showLoader("Loading oldest clips...");
            this.state.randomized = false;
            await this.state.fetchLowestVideos();
        } else if (this.state.state === "liked") {
            this.showLoader("Loading liked videos...");
            this.state.randomized = false;
            await this.state.fetchLikedVideos(this.user.getId());
        } else if (this.state.state === "new") {
            this.showLoader("Loading new clips...");
            this.state.randomized = false;
            await this.state.fetchNewVideos();
        }

        if (hasCache) {
            await this.loadVideos(this.state.state !== "random");
            void Promise.all([this.state.tagsPromise, this.state.taggedVideosPromise]);
        } else {
            this.showLoader();
            await Promise.all([this.state.tagsPromise, this.state.taggedVideosPromise]);
            await this.loadVideos(true);
        }

        if (!isNsfwAccepted()) {
            showNsfwModal(this.state, this.api, this.user, async () => {
                const activeIdx = this.getActiveIndexForSection(1);
                const currentId = this.getPlayerVideoId(this.html.videoPlayers[activeIdx]);
                if (currentId) {
                    const metadata = await this.getVideoMetadata(currentId);
                    if (this.state.isBlacklisted(metadata)) {
                        await this.loadVideos(false);
                    }
                }
            });
        }
    }

    async loadVideos(showSpinner = true): Promise<void> {
        if (showSpinner) {
            this.showLoader();
        }
        const revision = ++this.loadRevision;
        this.state.clearEmptyState();
        this.html.hideNoVideosBox();
        this.resetPlaybackSurface();

        // When multisection is enabled, ensure sections 1-4 play distinct random videos at start
        if (this.state.multiSection) {
            const currentPos = [1, 2, 3, 4].map((s) => this.state.positions[s as SectionId]);
            const hasDuplicateOrZero =
                !currentPos[1] ||
                !currentPos[2] ||
                !currentPos[3] ||
                currentPos[0] === currentPos[1] ||
                currentPos[0] === currentPos[2] ||
                currentPos[1] === currentPos[2];

            if (hasDuplicateOrZero) {
                this.initMultiSectionRandomVideos();
            }
        }

        if (this.state.state === "new" && (!this.state.newVideos || this.state.newVideos.length === 0)) {
            this.hideLoader();
            this.showNoVideosBox();
            return;
        }

        if ((this.state.state === "liked" || this.state.state === "favorite") && (!this.state.likedVideos || this.state.likedVideos.length === 0)) {
            this.hideLoader();
            this.showNoVideosBox();
            return;
        }

        const sections = this.getVisibleSections();
        const results = await Promise.all(sections.map(section => {
            const secRev = ++this.sectionLoadRevision[section];
            return this.loadSection(section, secRev);
        }));

        if (revision !== this.loadRevision) return;
        if (results.some(result => !result)) {
            this.hideLoader();
            this.showNoVideosBox();
            return;
        }
        this.hideLoader();
    }

    private initMultiSectionRandomVideos() {
        let pool: number[] = [];
        if (this.state.state === "new" && this.state.newVideos?.length) {
            pool = this.state.newVideos.map((v) => v.id);
        } else if ((this.state.state === "liked" || this.state.state === "favorite") && this.state.likedVideos?.length) {
            pool = this.state.likedVideos.map((v) => v.id);
        } else if (this.state.state === "trending" && this.state.trendingVideos?.length) {
            pool = this.state.trendingVideos.map((v) => v.id);
        } else if (this.state.state === "lowest" && this.state.lowestVideos?.length) {
            pool = this.state.lowestVideos.map((v) => v.id);
        } else if (this.state.allVideos?.length) {
            pool = this.state.allVideos.map((v) => v.id);
        } else if (this.state.taggedVideos?.length) {
            pool = this.state.taggedVideos.map((v) => v.id);
        }

        if (pool.length === 0) return;

        // Shuffle pool to assign distinct random videos to sections
        const shuffled = [...pool].sort(() => Math.random() - 0.5);
        const s1Current = this.state.positions[1];
        const remaining = shuffled.filter((id) => id !== s1Current);

        this.state.positions[1] = s1Current && pool.includes(s1Current) ? s1Current : (shuffled[0] || 0);
        this.state.positions[2] = remaining[0] || shuffled[1 % shuffled.length] || 0;
        this.state.positions[3] = remaining[1] || shuffled[2 % shuffled.length] || 0;
        this.state.positions[4] = remaining[2] || shuffled[3 % shuffled.length] || 0;
    }

    private getVisibleSections(): SectionId[] {
        return this.state.multiSection ? this.state.sectionIds : [1];
    }

    private getSectionPlayerIndexes(section: SectionId): [PlayerIndex, PlayerIndex] {
        const front = ((section - 1) * 2) as PlayerIndex;
        const back = (front + 1) as PlayerIndex;
        return [front, back];
    }

    private getVisibleActivePlayerIndexes(): PlayerIndex[] {
        const sections = this.getVisibleSections();
        const indexes: PlayerIndex[] = [];
        for (const section of sections) {
            const [front, back] = this.getSectionPlayerIndexes(section);
            const activeIdx = this.state.active[front] ? front : back;
            const player = this.html.videoPlayers[activeIdx];
            if (player && (player.src || this.getPlayerVideoId(player))) {
                indexes.push(activeIdx);
            }
        }
        return indexes.length > 0 ? indexes : [0];
    }

    private resetPlaybackSurface() {
        for (const section of this.state.sectionIds) {
            const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
            this.state.active[frontIndex] = true;
            this.state.active[backIndex] = false;
            this.state.playing[frontIndex] = false;
            this.state.playing[backIndex] = false;
            this.pendingSwap[section] = false;

            this.resetPlayer(this.html.videoPlayers[frontIndex]);
            this.resetPlayer(this.html.videoPlayers[backIndex]);
            this.setSectionVisualState(section, frontIndex);
        }
        this.updatePlayPauseIcon(false);
    }

    private resetPlayer(player: HTMLVideoElement) {
        player.pause();
        player.removeAttribute("src");
        player.load();
        player.poster = "";
        player.setAttribute("data-video-id", "0");
    }

    private async loadSection(section: SectionId, revision: number): Promise<boolean> {
        const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
        const frontPlayer = this.html.videoPlayers[frontIndex];
        const backPlayer = this.html.videoPlayers[backIndex];

        let currentVideoId = this.state.positions[section];
        if (!currentVideoId || currentVideoId === 0) {
            currentVideoId = await this.state.takeNextVideoId(section);
        }

        if (currentVideoId === 0) {
            if (!this.state.multiSection) {
                this.state.markEmpty();
            }
            return false;
        }

        let videoLoaded = false;

        while (currentVideoId !== 0) {
            this.configurePlayer(frontPlayer, currentVideoId, "auto");
            if (revision !== this.sectionLoadRevision[section]) return false;

            const ready = await this.waitForVideoReady(frontPlayer);
            if (ready) {
                videoLoaded = true;
                break;
            }

            console.warn(`Video ${currentVideoId} could not be loaded by link (404 or error). Trying next video...`);
            this.state.markVideoAsPlayed(currentVideoId);
            currentVideoId = await this.state.takeNextVideoId(section);
        }

        if (!videoLoaded || currentVideoId === 0) {
            if (!this.state.multiSection) {
                this.state.markEmpty();
            }
            return false;
        }

        this.setSectionActivePlayer(section, frontIndex);
        await this.playPlayer(frontPlayer, frontIndex);
        if (revision !== this.sectionLoadRevision[section]) return false;

        // Dismiss the loading overlay immediately once the first frame/chunk is ready and playback begins
        this.hideLoader();

        this.state.recordPlayedVideo(currentVideoId, section);
        this.updateModelLockUi();

        // Fetch metadata in the background without blocking the UI
        void this.getVideoMetadata(currentVideoId, true).then((currentMetadata) => {
            if (revision !== this.sectionLoadRevision[section]) return;
            if (this.state.adminMode && currentMetadata?.reactions?.length) {
                if (currentMetadata.reactions.length > 0) {
                    void this.loadSection(section, revision);
                    return;
                }
            }
            this.populateMetadataForm(section, currentMetadata);
        });

        // Preload next queued video in the background without holding up the visible player or loader
        void this.preloadNextVideo(section, backPlayer, currentVideoId, revision);

        return true;
    }

    private async preloadNextVideo(section: SectionId, backPlayer: HTMLVideoElement, currentVideoId: number, revision: number): Promise<void> {
        let nextVideoId = this.state.peekNextQueuedVideoId(currentVideoId, section);
        while (nextVideoId !== 0) {
            if (revision !== this.sectionLoadRevision[section]) return;
            this.queuePlayer(backPlayer, nextVideoId);
            const nextReady = await this.waitForVideoReady(backPlayer);
            if (revision !== this.sectionLoadRevision[section]) return;
            if (nextReady) break;
            console.warn(`Queued video ${nextVideoId} could not be loaded by link. Trying next...`);
            this.state.markVideoAsPlayed(nextVideoId);
            nextVideoId = this.state.computeNextVideoId(nextVideoId, section);
        }

        if (nextVideoId === 0) {
            this.resetPlayer(backPlayer);
        }
    }

    private configurePlayer(player: HTMLVideoElement, videoId: number, preload: "metadata" | "auto") {
        try {
            localStorage.setItem("clipflip_last_video_id", String(videoId));
        } catch (_) {}
        player.poster = this.buildPosterUrl(videoId);
        player.preload = preload;
        player.muted = this.muted;
        player.defaultMuted = true;
        player.volume = this.volume;
        player.playsInline = true;
        player.autoplay = false;
        player.loop = this.isWatchMode();
        player.src = this.buildVideoUrl(videoId);
        player.setAttribute("data-video-id", String(videoId));
        player.load();
    }

    private async queuePlayer(player: HTMLVideoElement, videoId: number): Promise<void> {
        this.configurePlayer(player, videoId, "auto");
        player.pause();
    }

    private buildVideoUrl(videoId: number): string {
        const folderMap = [
            { max: 11255, folder: config.videoSourcePath },
            { max: Infinity, folder: config.videoSourcePath2 }
        ];
        const match = folderMap.find(rule => videoId <= rule.max);
        const folder = this.state.state === "new" ? config.videoSourcePathNew : match?.folder;
        if (!match) throw new Error(`No folder mapping found for videoId: ${videoId}`);
        return `${folder}${videoId}.mp4`;
    }

    private buildPosterUrl(videoId: number): string {
        if (this.state.state === "new") return `${config.videoSourcePathNew}thumbnails/${videoId}_first.jpg`;
        return `${config.videoThumbnailPath}${videoId}.jpg`;
    }

    private getPlayerVideoId(player: HTMLVideoElement): number {
        return Number(player.getAttribute("data-video-id") || "0");
    }

    public isWatchMode(): boolean {
        if (typeof window === "undefined") return false;
        return window.location.pathname.startsWith("/watch/") || new URLSearchParams(window.location.search).has("id");
    }

    public isModalOrOverlayActive(): boolean {
        const isRouteActive = typeof window !== "undefined" && (
            window.location.pathname.startsWith("/model/") ||
            window.location.hash.startsWith("#model/") ||
            window.location.hash.startsWith("#/model/") ||
            window.location.pathname.startsWith("/tag/") ||
            window.location.hash.startsWith("#tag/") ||
            window.location.hash.startsWith("#/tag/")
        );
        const isModelOpen = Boolean(
            this.modelPage?.isModelOpen() ||
            (typeof document !== "undefined" && document.getElementById("model-view")?.classList.contains("hidden") === false)
        );
        const isTagOpen = Boolean(
            this.tagPage?.isTagOpen() ||
            (typeof document !== "undefined" && document.getElementById("tag-view")?.classList.contains("hidden") === false)
        );
        const isProfileOpen = typeof document !== "undefined" &&
            document.getElementById("profile-view")?.classList.contains("hidden") === false;
        return Boolean(isRouteActive || isModelOpen || isTagOpen || isProfileOpen);
    }

    public pauseAll() {
        this.html.videoPlayers.forEach((player, index) => {
            if (!player.paused) {
                player.pause();
            }
            this.state.playing[index as PlayerIndex] = false;
        });
        this.updatePlayPauseIcon(false);
    }

    private async playPlayer(player: HTMLVideoElement, index: PlayerIndex) {
        if (this.isModalOrOverlayActive()) {
            player.pause();
            this.state.playing[index] = false;
            this.updatePlayPauseIcon(false);
            return;
        }

        try {
            player.loop = this.isWatchMode();
            player.muted = this.muted;
            await player.play();
            if (this.isModalOrOverlayActive()) {
                player.pause();
                this.state.playing[index] = false;
                this.updatePlayPauseIcon(false);
                return;
            }
            this.state.playing[index] = true;
            this.updatePlayPauseIcon(true);
        } catch (error) {
            console.warn("Autoplay was blocked or interrupted, retrying with muted:", error);
            try {
                if (this.isModalOrOverlayActive()) {
                    player.pause();
                    this.state.playing[index] = false;
                    this.updatePlayPauseIcon(false);
                    return;
                }
                player.muted = true;
                this.muted = true;
                this.syncAudioState();
                await player.play();
                if (this.isModalOrOverlayActive()) {
                    player.pause();
                    this.state.playing[index] = false;
                    this.updatePlayPauseIcon(false);
                    return;
                }
                this.state.playing[index] = true;
                this.updatePlayPauseIcon(true);
            } catch (fallbackError) {
                this.state.playing[index] = false;
                console.error("Autoplay retry also failed:", fallbackError);
            }
        }
    }

    private async waitForPlaybackStart(player: HTMLVideoElement): Promise<boolean> {
        if (!this.getPlayerVideoId(player)) return false;
        if (!player.paused && player.currentTime > 0) return true;

        return new Promise<boolean>((resolve) => {
            const timeout = window.setTimeout(() => cleanup(false), 1500);
            const cleanup = (result: boolean) => {
                window.clearTimeout(timeout);
                player.removeEventListener("playing", handlePlaying);
                player.removeEventListener("timeupdate", handleTimeUpdate);
                player.removeEventListener("error", handleError);
                resolve(result);
            };
            const handlePlaying = () => cleanup(true);
            const handleTimeUpdate = () => { if (!player.paused && player.currentTime > 0) cleanup(true); };
            const handleError = () => cleanup(false);
            player.addEventListener("playing", handlePlaying, { once: true });
            player.addEventListener("timeupdate", handleTimeUpdate);
            player.addEventListener("error", handleError, { once: true });
        });
    }

    private updatePlayPauseIcon(isPlaying: boolean) {
        this.html.iconPlay.classList.toggle("hidden", isPlaying);
        this.html.iconPause.classList.toggle("hidden", !isPlaying);
    }

    private setSectionActivePlayer(section: SectionId, activeIndex: PlayerIndex) {
        const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
        const inactiveIndex = activeIndex === frontIndex ? backIndex : frontIndex;
        this.state.active[activeIndex] = true;
        this.state.active[inactiveIndex] = false;
        this.state.playing[inactiveIndex] = false;
        this.setSectionVisualState(section, activeIndex);
    }

    private setSectionVisualState(section: SectionId, activeIndex: PlayerIndex) {
        const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
        const frontSlot = this.html.videoPlayers[frontIndex].parentElement;
        const backSlot = this.html.videoPlayers[backIndex].parentElement;
        if (!frontSlot || !backSlot) return;

        const frontIsActive = activeIndex === frontIndex;
        frontSlot.classList.toggle("onscreen", frontIsActive);
        frontSlot.classList.toggle("offscreen-right", !frontIsActive);
        backSlot.classList.toggle("onscreen", !frontIsActive);
        backSlot.classList.toggle("offscreen-right", frontIsActive);
    }

    attachMetadataTabListeners() {
        this.html.metadata?.metaDataTabs &&
            Object.values(this.html.metadata.metaDataTabs).forEach((metaTab) => {
                if (!metaTab) return;
                metaTab.onclick = async (e) => {
                    const targetBtn = (e.target as HTMLElement)?.closest<HTMLButtonElement>(".metadata-tab");
                    if (!targetBtn) return;
                    const mode = targetBtn.dataset.mode as "random" | "trending" | "lowest" | "liked" | "new" | "favorite" | "model";
                    if (!mode) return;
                    if (mode === "model") {
                        await this.switchMode("random");
                        return;
                    }
                    if (mode === "liked" && !this.user.currentUser) {
                        this.user.promptLogin("Please sign in to view your liked videos");
                        return;
                    }
                    const isAdmin = !!this.user.currentUser?.isAdmin || (!this.user.currentUser?.isGuest && this.user.currentUser?.email?.toLowerCase() === "belendorrr@gmail.com");
                    if (mode === "lowest" && !isAdmin) {
                        this.user.promptLogin("Admin sign-in required for Oldest mode");
                        return;
                    }
                    metaTab.querySelectorAll(".metadata-tab").forEach(t => t.classList.remove("active"));
                    targetBtn.classList.add("active");
                    await this.switchMode(mode);
                };
            });

        this.state.sectionIds.forEach((section) => {
            this.html.metadata.metaDataInputs[section]?.forEach((input) => {
                input.addEventListener("focus", (event) => {
                    const target = event.target as HTMLInputElement;
                    target.dataset.originalValue = target.value.trim();
                });

                input.addEventListener("keydown", (event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        (event.target as HTMLElement).blur();
                    }
                });

                input.addEventListener("blur", async (event) => {
                    const target = event.target as HTMLInputElement;
                    const key = target.name || target.dataset.key || target.id;
                    if (!key || key === "id") return;

                    const newValue = target.value.trim();
                    const prevValue = target.dataset.originalValue ?? "";

                    if (newValue === prevValue) {
                        return;
                    }

                    target.dataset.originalValue = newValue;

                    if (key === "title" || key === "Title") {
                        await this.handleTitleBlur(section, target, newValue);
                    } else {
                        await this.updateMeta(section, key, newValue);
                    }
                });
            });
        });
    }

    private async navigateBack(section: SectionId = 1) {
        if (this.pendingSwap[section]) return;

        let prevVideoId = this.state.canGoBack() ? this.state.getPreviousVideoId() : null;
        if (!prevVideoId && (this.state.state === "model" || !this.state.randomized)) {
            const currentId = this.state.positions[section] || 0;
            const fallbackId = this.state.computePrevVideoId(currentId, section);
            if (fallbackId && fallbackId !== currentId) {
                prevVideoId = fallbackId;
            }
        }

        if (!prevVideoId) {
            console.log("No previous video in history or sequence");
            return;
        }

        this.pendingSwap[section] = true;
        console.log(`↩ Navigating back to previous video: ${prevVideoId}`);

        try {
            const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
            const activeIndex = this.state.active[frontIndex] ? frontIndex : backIndex;
            const nextIndex = activeIndex === frontIndex ? backIndex : frontIndex;

            const currentPlayer = this.html.videoPlayers[activeIndex];
            const nextPlayer = this.html.videoPlayers[nextIndex];

            // Configure standby player with previous video and perform smooth dual-slot swap
            this.configurePlayer(nextPlayer, prevVideoId, "auto");
            const ready = await this.waitForVideoReady(nextPlayer);

            if (ready) {
                await this.playPlayer(nextPlayer, nextIndex);
                this.setSectionActivePlayer(section, nextIndex);
                this.state.playing[nextIndex] = true;
                this.updatePlayPauseIcon(true);
                currentPlayer.pause();

                if (!this.state.randomized && typeof window !== "undefined" && window.history?.replaceState) {
                    if (window.location.pathname.startsWith("/watch/")) {
                        window.history.replaceState(null, "", `/watch/${prevVideoId}`);
                    } else {
                        const currentUrl = new URL(window.location.href);
                        if (currentUrl.searchParams.has("id")) {
                            currentUrl.searchParams.set("id", String(prevVideoId));
                            window.history.replaceState(null, "", currentUrl.toString());
                        }
                    }
                }

                this.getVideoMetadata(prevVideoId)
                    .then((meta) => this.populateMetadataForm(section, meta))
                    .catch((err) => console.error(err));

                this.updateModelLockUi();

                // Pre-queue the video that comes after prevVideoId in forward history on currentPlayer
                const nextForwardId = this.state.peekNextQueuedVideoId(prevVideoId, section);
                if (nextForwardId && nextForwardId !== 0) {
                    this.queuePlayer(currentPlayer, nextForwardId);
                    void this.waitForVideoReady(currentPlayer);
                }
            } else {
                // Fallback: configure on active player directly if standby load timed out
                this.configurePlayer(currentPlayer, prevVideoId, "auto");
                await this.waitForVideoReady(currentPlayer);
                await this.playPlayer(currentPlayer, activeIndex);
                this.state.playing[activeIndex] = true;
                this.updatePlayPauseIcon(true);

                this.getVideoMetadata(prevVideoId)
                    .then((meta) => this.populateMetadataForm(section, meta))
                    .catch((err) => console.error(err));

                this.updateModelLockUi();
            }
        } finally {
            this.pendingSwap[section] = false;
        }
    }

    public async navigateToVideo(targetVideoId: number, section: SectionId = 1) {
        if (this.pendingSwap[section] || !targetVideoId || targetVideoId === 0) return;
        this.pendingSwap[section] = true;
        console.log(`Navigating to video: ${targetVideoId} in section ${section}`);

        try {
            const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
            const activeIndex = this.state.active[frontIndex] ? frontIndex : backIndex;
            const nextIndex = activeIndex === frontIndex ? backIndex : frontIndex;

            const currentPlayer = this.html.videoPlayers[activeIndex];
            const nextPlayer = this.html.videoPlayers[nextIndex];

            this.configurePlayer(nextPlayer, targetVideoId, "auto");
            const ready = await this.waitForVideoReady(nextPlayer);

            if (ready) {
                await this.playPlayer(nextPlayer, nextIndex);
                this.setSectionActivePlayer(section, nextIndex);
                this.state.playing[nextIndex] = true;
                this.updatePlayPauseIcon(true);
                currentPlayer.pause();

                this.state.recordOrSelectHistoryVideo(targetVideoId, section);

                if (!this.state.randomized && typeof window !== "undefined" && window.history?.replaceState) {
                    if (window.location.pathname.startsWith("/watch/")) {
                        window.history.replaceState(null, "", `/watch/${targetVideoId}`);
                    } else {
                        const currentUrl = new URL(window.location.href);
                        if (currentUrl.searchParams.has("id")) {
                            currentUrl.searchParams.set("id", String(targetVideoId));
                            window.history.replaceState(null, "", currentUrl.toString());
                        }
                    }
                }

                this.getVideoMetadata(targetVideoId)
                    .then((meta) => this.populateMetadataForm(section, meta))
                    .catch((err) => console.error(err));

                this.updateModelLockUi();

                const nextForwardId = this.state.peekNextQueuedVideoId(targetVideoId, section);
                if (nextForwardId && nextForwardId !== 0) {
                    this.queuePlayer(currentPlayer, nextForwardId);
                    void this.waitForVideoReady(currentPlayer);
                }
            } else {
                this.configurePlayer(currentPlayer, targetVideoId, "auto");
                await this.waitForVideoReady(currentPlayer);
                await this.playPlayer(currentPlayer, activeIndex);
                this.state.playing[activeIndex] = true;
                this.updatePlayPauseIcon(true);

                this.state.recordOrSelectHistoryVideo(targetVideoId, section);

                this.getVideoMetadata(targetVideoId)
                    .then((meta) => this.populateMetadataForm(section, meta))
                    .catch((err) => console.error(err));

                this.updateModelLockUi();
            }
        } finally {
            this.pendingSwap[section] = false;
        }
    }

    private attachEventListeners() {
        const navLeft = document.getElementById('nav-left');
        const navCenter = document.getElementById('nav-center');
        const navRight = document.getElementById('nav-right');
        const videoFront = document.getElementById('v1-front') as HTMLVideoElement | null;
        const videoBack = document.getElementById('v1-back') as HTMLVideoElement | null;

        let lastTouchTime = 0;
        let isSwipingGesture = false;
        let justSwiped = false;

        const triggerNext = () => {
            if (navRight) {
                navRight.style.transition = 'transform 0.1s';
                navRight.style.transform = 'scale(0.85)';
                setTimeout(() => navRight.style.transform = 'scale(1)', 150);
            }
            const section = (this.state.multiSection ? this.focusedSection : 1) as SectionId;
            const [frontIdx, backIdx] = this.getSectionPlayerIndexes(section);
            const activeIdx = this.state.active[frontIdx] ? frontIdx : backIdx;
            void this.handlePlayerEnded(activeIdx, true);
        };

        const triggerBack = async () => {
            if (navLeft) {
                navLeft.style.transition = 'transform 0.1s';
                navLeft.style.transform = 'scale(0.85)';
                setTimeout(() => navLeft.style.transform = 'scale(1)', 150);
            }
            const section = (this.state.multiSection ? this.focusedSection : 1) as SectionId;
            await this.navigateBack(section);
        };

        const triggerNextTitle = async () => {
            const section = (this.state.multiSection ? this.focusedSection : 1) as SectionId;
            const currentId = this.state.positions[section] || 0;
            const nextVideoId = this.state.findDifferentTitledVideoId(currentId, section, "next");
            if (nextVideoId && nextVideoId !== 0 && nextVideoId !== currentId) {
                await this.navigateToVideo(nextVideoId, section);
            } else {
                triggerNext();
            }
        };

        const triggerPrevTitle = async () => {
            const section = (this.state.multiSection ? this.focusedSection : 1) as SectionId;
            const currentId = this.state.positions[section] || 0;
            const prevVideoId = this.state.findDifferentTitledVideoId(currentId, section, "prev");
            if (prevVideoId && prevVideoId !== 0 && prevVideoId !== currentId) {
                await this.navigateToVideo(prevVideoId, section);
            } else {
                await triggerBack();
            }
        };

        if (navLeft) {
            navLeft.addEventListener('click', async (e) => {
                if (isSwipingGesture || justSwiped) {
                    return;
                }
                e.stopPropagation();
                await triggerBack();
            });
        }

        if (navCenter && videoFront && videoBack) {
            navCenter.addEventListener('click', (e) => {
                if (isSwipingGesture || justSwiped) {
                    return;
                }
                e.stopPropagation();
                navCenter.style.transition = 'transform 0.1s';
                navCenter.style.transform = 'scale(0.85)';
                setTimeout(() => navCenter.style.transform = 'scale(1)', 150);
                this.html.playPauseBtn.click();
            });
        }

        if (navRight) {
            navRight.addEventListener('click', (e) => {
                if (isSwipingGesture || justSwiped) {
                    return;
                }
                e.stopPropagation();
                triggerNext();
            });
        }

        // ── Mobile Swipe Navigation ────────────────────────────────
        // Swipe Left or Swipe Up   = Next clip
        // Swipe Right or Swipe Down = Previous (Back) clip
        let touchStartX = 0;
        let touchStartY = 0;
        let touchStartTime = 0;
        let isTouchTracking = false;
        let currentTargetSlot: HTMLElement | null = null;

        const SWIPE_THRESHOLD = 45;
        const SWIPE_MAX_TIME = 800;

        const isInteractiveElement = (el: HTMLElement | null): boolean => {
            if (!el) return false;
            // Block swipes if any modal or overlay is open
            if (
                document.body.classList.contains('modal-open') ||
                document.getElementById('profile-view')?.classList.contains('hidden') === false ||
                document.getElementById('model-view')?.classList.contains('hidden') === false ||
                document.querySelector('.nsfw-overlay') !== null ||
                document.querySelector('.cf-confirm-modal') !== null
            ) {
                return true;
            }
            if (
                el.closest(
                    "#advancedPanel, .advanced-panel, .tag-card, .search-container, #toolbar, .toolbar, #model-lock-indicator, .model-lock-indicator, #profile-view, .profile-view, .profile-modal, #model-view, .model-view, .model-modal, .nsfw-overlay, .nsfw-modal, .cf-confirm-modal, .login-prompt-toast, #top-toolbar, .tag-container, .metadata-tag-list, .metadata-form, .upload-form, #search-modal, .search-modal, #user-dropdown, .user-dropdown-menu"
                )
            ) {
                return true;
            }
            return Boolean(
                el.tagName === "INPUT" ||
                el.tagName === "TEXTAREA" ||
                el.tagName === "SELECT" ||
                el.tagName === "BUTTON" ||
                el.tagName === "A" ||
                el.isContentEditable ||
                el.closest("input, textarea, select, button, a, [contenteditable='true']")
            );
        };

        const getActiveSlot = (): HTMLElement | null => {
            const section = (this.state.multiSection ? this.focusedSection : 1) as SectionId;
            const [frontIdx, backIdx] = this.getSectionPlayerIndexes(section);
            const activeIdx = this.state.active[frontIdx] ? frontIdx : backIdx;
            return this.html.videoPlayers[activeIdx]?.parentElement || null;
        };

        const resetSlotAnimation = (slot: HTMLElement | null) => {
            if (!slot) return;
            slot.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.22s ease';
            slot.style.transform = 'translate3d(0, 0, 0)';
            slot.style.opacity = '1';
            setTimeout(() => {
                slot.style.transition = '';
                slot.style.transform = '';
                slot.style.opacity = '';
            }, 240);
        };

        const animateSlotOut = (slot: HTMLElement | null, transX: string, transY: string) => {
            if (!slot) return;
            slot.style.transition = 'transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.2s ease-out';
            slot.style.transform = `translate3d(${transX}, ${transY}, 0)`;
            slot.style.opacity = '0';
            setTimeout(() => {
                slot.style.transition = '';
                slot.style.transform = '';
                slot.style.opacity = '';
            }, 240);
        };

        const onTouchStart = (e: TouchEvent) => {
            lastTouchTime = Date.now();
            if (e.touches.length !== 1) {
                isTouchTracking = false;
                return;
            }

            const target = e.target as HTMLElement | null;
            if (isInteractiveElement(target)) {
                isTouchTracking = false;
                return;
            }

            isTouchTracking = true;
            isSwipingGesture = false;
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
            touchStartTime = Date.now();

            currentTargetSlot = getActiveSlot();
            if (currentTargetSlot) {
                currentTargetSlot.style.transition = 'none';
            }
        };

        const onTouchMove = (e: TouchEvent) => {
            if (!isTouchTracking || e.touches.length !== 1) return;

            const currentX = e.touches[0].clientX;
            const currentY = e.touches[0].clientY;
            const deltaX = currentX - touchStartX;
            const deltaY = currentY - touchStartY;
            const absX = Math.abs(deltaX);
            const absY = Math.abs(deltaY);

            if (absX > 8 || absY > 8) {
                isSwipingGesture = true;
                if (e.cancelable) {
                    e.preventDefault();
                }

                // Interactive drag feedback while swiping
                if (currentTargetSlot) {
                    if (absX >= absY) {
                        const dragX = deltaX * 0.72;
                        currentTargetSlot.style.transform = `translate3d(${dragX}px, 0, 0)`;
                        currentTargetSlot.style.opacity = `${Math.max(0.4, 1 - Math.abs(dragX) / 450)}`;
                    } else {
                        const dragY = deltaY * 0.72;
                        currentTargetSlot.style.transform = `translate3d(0, ${dragY}px, 0)`;
                        currentTargetSlot.style.opacity = `${Math.max(0.4, 1 - Math.abs(dragY) / 450)}`;
                    }
                }
            }
        };

        const onTouchEnd = (e: TouchEvent) => {
            lastTouchTime = Date.now();
            if (!isTouchTracking) return;
            isTouchTracking = false;

            const slotToAnimate = currentTargetSlot;
            currentTargetSlot = null;

            const duration = Date.now() - touchStartTime;
            if (duration > SWIPE_MAX_TIME) {
                resetSlotAnimation(slotToAnimate);
                return;
            }

            const changedTouch = e.changedTouches[0];
            if (!changedTouch) {
                resetSlotAnimation(slotToAnimate);
                return;
            }

            const deltaX = changedTouch.clientX - touchStartX;
            const deltaY = changedTouch.clientY - touchStartY;
            const absX = Math.abs(deltaX);
            const absY = Math.abs(deltaY);

            if (absX < SWIPE_THRESHOLD && absY < SWIPE_THRESHOLD) {
                // Tap, not a swipe - smoothly reset position
                resetSlotAnimation(slotToAnimate);
                return;
            }

            let isNext = false;
            let isBack = false;
            let isNextTitle = false;
            let isPrevTitle = false;
            let outX = '0';
            let outY = '0';

            // Mobile gesture mapping:
            // Horizontal swipe (Left / Right): Next clip / Previous clip
            // Vertical swipe (Up / Down): Next different title / Previous different title
            if (absX >= absY) {
                if (deltaX < -SWIPE_THRESHOLD) {
                    isNext = true;
                    outX = '-40%';
                } else if (deltaX > SWIPE_THRESHOLD) {
                    isBack = true;
                    outX = '40%';
                }
            } else {
                if (deltaY < -SWIPE_THRESHOLD) {
                    isNextTitle = true;
                    outY = '-40%';
                } else if (deltaY > SWIPE_THRESHOLD) {
                    isPrevTitle = true;
                    outY = '40%';
                }
            }

            if (isNext || isBack || isNextTitle || isPrevTitle) {
                justSwiped = true;
                setTimeout(() => {
                    justSwiped = false;
                }, 400);
            }

            if (isNext) {
                if (e.cancelable) e.preventDefault();
                animateSlotOut(slotToAnimate, outX, outY);
                triggerNext();
            } else if (isBack) {
                if (e.cancelable) e.preventDefault();
                animateSlotOut(slotToAnimate, outX, outY);
                void triggerBack();
            } else if (isNextTitle) {
                if (e.cancelable) e.preventDefault();
                animateSlotOut(slotToAnimate, outX, outY);
                void triggerNextTitle();
            } else if (isPrevTitle) {
                if (e.cancelable) e.preventDefault();
                animateSlotOut(slotToAnimate, outX, outY);
                void triggerPrevTitle();
            } else {
                resetSlotAnimation(slotToAnimate);
            }
        };

        window.addEventListener("touchstart", onTouchStart, { passive: true });
        window.addEventListener("touchmove", onTouchMove, { passive: false });
        window.addEventListener("touchend", onTouchEnd, { passive: false });
        window.addEventListener("touchcancel", () => {
            isTouchTracking = false;
            if (currentTargetSlot) {
                currentTargetSlot.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
                currentTargetSlot.style.transform = '';
                currentTargetSlot.style.opacity = '';
                currentTargetSlot = null;
            }
        }, { passive: true });

        document.addEventListener('keydown', (e) => {
            const target = e.target as HTMLElement | null;
            const active = document.activeElement as HTMLElement | null;
            const isEditing = (el: HTMLElement | null) =>
                Boolean(
                    el &&
                    (el.tagName === 'INPUT' ||
                     el.tagName === 'TEXTAREA' ||
                     el.tagName === 'SELECT' ||
                     el.isContentEditable ||
                     el.closest('input, textarea, select, [contenteditable="true"]'))
                );

            if (isEditing(target) || isEditing(active)) {
                return;
            }

            if (e.key === 'ArrowLeft') navLeft?.click();
            else if (e.key === ' ' || e.key === 'Spacebar') {
                e.preventDefault();
                if (this.isModalOrOverlayActive()) return;
                navCenter?.click();
            }
            else if (e.key === 'ArrowRight') navRight?.click();
            else if (e.key === 'ArrowUp') {
                e.preventDefault();
                void triggerNextTitle();
            }
            else if (e.key === 'ArrowDown') {
                e.preventDefault();
                void triggerPrevTitle();
            }
        });

        this.html.playPauseBtn.addEventListener("click", async () => {
            if (this.isTogglingPlay) return;
            this.isTogglingPlay = true;
            setTimeout(() => { this.isTogglingPlay = false; }, 200);

            if (this.isModalOrOverlayActive()) {
                return;
            }

            const activeIndexes = this.getVisibleActivePlayerIndexes();
            if (activeIndexes.length === 0) return;
            const anyPlaying = activeIndexes.some((index) => {
                const player = this.html.videoPlayers[index];
                return player && !player.paused;
            });
            this.updatePlayPauseIcon(!anyPlaying);
            await Promise.all(activeIndexes.map((index) => this.togglePlayPause(index, true)));
        });

        this.html.fullscreenButton.addEventListener("click", () => { void this.toggleFullscreen(); });
        document.addEventListener("fullscreenchange", () => {
            this.html.fullscreenButton.classList.toggle("is-fullscreen", !!document.fullscreenElement);
        });

        const volumeTrackBar = document.getElementById("volumeTrackBar");
        const trackContainer = document.getElementById("volumeTrackContainer");
        const volumeWrapper = document.getElementById("volumeSliderWrapper");
        let isDraggingVolume = false;

        const updateVolumeFromPointer = (clientY: number) => {
            const targetEl = volumeTrackBar || trackContainer;
            if (!targetEl) return;
            const rect = targetEl.getBoundingClientRect();
            const rawPercent = ((rect.bottom - clientY) / rect.height) * 100;
            const clamped = Math.max(0, Math.min(100, Math.round(rawPercent)));
            this.volume = clamped / 100;
            this.muted = clamped === 0;
            this.syncAudioState();
        };

        const handlePointerDown = (e: PointerEvent) => {
            e.stopPropagation();
            e.preventDefault();
            isDraggingVolume = true;
            try { (e.currentTarget as HTMLElement)?.setPointerCapture(e.pointerId); } catch (_) {}
            volumeWrapper?.classList.add("is-active");
            updateVolumeFromPointer(e.clientY);
        };

        const handlePointerMove = (e: PointerEvent) => {
            if (!isDraggingVolume) return;
            e.stopPropagation();
            e.preventDefault();
            updateVolumeFromPointer(e.clientY);
        };

        const handlePointerUp = (e: PointerEvent) => {
            if (isDraggingVolume) {
                isDraggingVolume = false;
                try { (e.currentTarget as HTMLElement)?.releasePointerCapture(e.pointerId); } catch (_) {}
                volumeWrapper?.classList.remove("is-active");
            }
        };

        [trackContainer, volumeTrackBar].forEach((el) => {
            if (!el) return;
            el.addEventListener("pointerdown", handlePointerDown);
            el.addEventListener("pointermove", handlePointerMove);
            el.addEventListener("pointerup", handlePointerUp);
            el.addEventListener("pointercancel", handlePointerUp);
        });

        this.html.muteToggle.addEventListener("click", (e) => {
            e.stopPropagation();
            this.muted = !this.muted;
            if (!this.muted && this.volume === 0) {
                this.volume = 0.5;
            }
            this.syncAudioState();
        });
        this.syncAudioState();

        this.html.reloadToggle.addEventListener("click", () => { window.location.replace("/"); });

        const uploadToolbarButton = document.getElementById("uploadVideoBtn") as HTMLButtonElement | null;
        uploadToolbarButton?.addEventListener("click", async () => {
            if (!this.user.currentUser && !config.isLocal) {
                this.user.promptLogin("Please sign in to upload videos");
                return;
            }
            const shouldOpen = this.html.metadata.uploadFormWrapper?.classList.contains("hidden") ?? false;
            if (shouldOpen) await this.html.metadata.populateUploadTagSelect();
            this.html.metadata.setUploadFormVisibility(shouldOpen);
        });

        this.html.appRoot.addEventListener("dblclick", (event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest("button, input, select, textarea, .tag-card")) return;
            void this.toggleFullscreen();
        });

        this.html.multiscreenButton.addEventListener("click", () => {
            this.state.multiSection = !this.state.multiSection;
            this.html.multiscreenButton.classList.toggle("is-active", this.state.multiSection);
            if (this.state.multiSection) {
                this.state.sectionIds = [1, 2, 3, 4];
                [1, 2, 3, 4].forEach((s) => {
                    if (!this.state.activeTags.has(s as SectionId)) {
                        this.state.activeTags.set(s as SectionId, s === 1 ? (this.state.activeTags.get(1) || []) : []);
                    }
                });
                Array.from(document.getElementsByClassName("player")).forEach((player) => {
                    (player as HTMLElement).style.objectFit = "cover";
                });
                this.initMultiSectionRandomVideos();
            } else {
                this.state.sectionIds = [1];
                Array.from(document.getElementsByClassName("player")).forEach((player) => {
                    (player as HTMLElement).style.objectFit = "contain";
                });
            }
            this.html.init();
            this.html.metadata.init();
            this.loadVideos();
        });

        [1, 2, 3, 4].forEach((s) => {
            const secEl = document.getElementById(`section-${s}`);
            if (secEl) {
                secEl.addEventListener("pointerdown", () => {
                    this.focusedSection = s as SectionId;
                }, { passive: true });
            }
        });

        this.attachSearchListeners();
        this.attachPlayerListeners();
        this.attachMetadataTabListeners();
    }

    private async toggleFullscreen() {
        if (!document.fullscreenElement) {
            try { await document.documentElement.requestFullscreen(); } catch (error) { console.error(`Error: ${(error as Error).message}`); }
            return;
        }
        await document.exitFullscreen();
    }

    private syncAudioState() {
        this.html.muteToggle.classList.toggle("is-muted", this.muted);
        this.html.videoPlayers.forEach((player) => {
            player.muted = this.muted;
            player.volume = this.volume;
        });

        const fillEl = document.getElementById("volumeTrackFill");
        const thumbEl = document.getElementById("volumeTrackThumb");
        const volumeHint = document.getElementById("volumeSliderHint");
        const percent = Math.round(this.volume * 100);

        if (this.muted) {
            if (fillEl) fillEl.style.height = "0%";
            if (thumbEl) thumbEl.style.bottom = "0%";
            if (volumeHint) volumeHint.textContent = "Muted";
        } else {
            if (fillEl) fillEl.style.height = `${percent}%`;
            if (thumbEl) thumbEl.style.bottom = `${percent}%`;
            if (volumeHint) volumeHint.textContent = `${percent}%`;
        }

        try {
            localStorage.setItem("clipflip_volume", String(this.volume));
            localStorage.setItem("clipflip_muted", String(this.muted));
        } catch (_) {}
    }

    private updateUploadButtonState() {
        const uploadToolbarButton = document.getElementById("uploadVideoBtn") as HTMLButtonElement | null;
        if (!uploadToolbarButton) return;
        const isLoggedIn = !!this.user?.currentUser || config.isLocal;
        uploadToolbarButton.classList.toggle("is-disabled", !isLoggedIn);
        uploadToolbarButton.title = isLoggedIn ? "Upload Video" : "Sign in to upload videos";
    }

    private attachSearchListeners() {
        const searchInput = document.getElementById("search-input") as HTMLInputElement | null;
        const advancedPanel = document.getElementById("advancedPanel") as HTMLElement | null;
        if (!searchInput || !advancedPanel) return;

        const adjustPanelHeight = () => {
            if (advancedPanel.classList.contains("hidden")) return;
            const toolbarEl = document.getElementById("toolbar");
            const vv = window.visualViewport;
            const viewportHeight = vv ? vv.height : window.innerHeight;
            const toolbarRect = toolbarEl?.getBoundingClientRect();
            const toolbarTop = toolbarRect ? toolbarRect.top : (viewportHeight - 56);

            // Keep top margin so top tag images are never pushed above the top edge of screen
            const topMargin = 12;
            const availableHeight = Math.max(130, Math.floor(toolbarTop - topMargin));
            advancedPanel.style.maxHeight = `${availableHeight}px`;
        };

        const openSearchPanel = () => {
            advancedPanel.classList.remove("hidden");
            adjustPanelHeight();
            const val = searchInput.value.trim();
            if (!val) {
                this.renderTagResults(this.state.tags, advancedPanel, searchInput);
            }
            advancedPanel.scrollTop = 0;
            requestAnimationFrame(() => {
                adjustPanelHeight();
                advancedPanel.scrollTop = 0;
            });
            setTimeout(() => {
                adjustPanelHeight();
                advancedPanel.scrollTop = 0;
            }, 320);
        };

        const closeSearchPanel = () => {
            advancedPanel.classList.add("hidden");
            advancedPanel.style.maxHeight = "";
            searchInput.blur();
        };

        const stopTouchPropagation = (e: TouchEvent) => {
            e.stopPropagation();
        };
        advancedPanel.addEventListener("touchstart", stopTouchPropagation, { passive: true });
        advancedPanel.addEventListener("touchmove", stopTouchPropagation, { passive: true });
        advancedPanel.addEventListener("touchend", stopTouchPropagation, { passive: true });

        window.visualViewport?.addEventListener("resize", adjustPanelHeight);
        window.visualViewport?.addEventListener("scroll", adjustPanelHeight);
        window.addEventListener("resize", adjustPanelHeight);

        searchInput.addEventListener("focus", openSearchPanel);
        searchInput.addEventListener("click", openSearchPanel);

        // Capture phase click listener: if clicking outside the tag thumbnail bar while open,
        // close it and consume the event completely so it does not stop or skip video playback!
        window.addEventListener(
            "click",
            (e) => {
                if (advancedPanel.classList.contains("hidden")) return;
                const target = e.target as HTMLElement | null;
                if (!target) return;
                if (!advancedPanel.contains(target) && target !== searchInput) {
                    closeSearchPanel();
                    e.preventDefault();
                    e.stopPropagation();
                }
            },
            true
        );

        searchInput.addEventListener("input", async (event) => {
            const value = (event.target as HTMLInputElement).value.trim();
            advancedPanel.classList.remove("hidden");
            adjustPanelHeight();
            if (!value) {
                this.renderTagResults(this.state.tags, advancedPanel, searchInput);
                advancedPanel.scrollTop = 0;
                return;
            }
            this.searchAbortController?.abort();
            this.searchAbortController = new AbortController();
            try {
                const tags = await this.api.fetchTags(value);
                this.renderTagResults(tags, advancedPanel, searchInput);
                adjustPanelHeight();
                advancedPanel.scrollTop = 0;
            } catch (error) {
                if ((error as Error).name !== "AbortError") console.error("Failed to search tags", error);
            }
        });

        const performSearch = async () => {
            const query = searchInput.value.trim();
            closeSearchPanel();
            if (!query) {
                if ((this.state.activeTags.get(1)?.length ?? 0) > 0) {
                    this.state.resetActiveTags();
                    await this.state.fetchVideosByTags(1);
                    await this.loadVideos();
                }
                return;
            }

            const matchedTag = this.state.allTags.find(
                (t) => t.title.toLowerCase() === query.toLowerCase()
            )?.title || query;

            await this.toggleTag(matchedTag, true);
        };

        searchInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                void performSearch();
            } else if (e.key === "Escape") {
                closeSearchPanel();
            }
        });

        const searchIcon = searchInput.parentElement?.querySelector(".search-icon");
        if (searchIcon) {
            searchIcon.addEventListener("click", () => {
                void performSearch();
            });
        }
    }

    private attachPlayerListeners() {
        this.html.videoPlayers.forEach((player, index) => {
            player.addEventListener("ended", () => { this.handlePlayerEnded(index as PlayerIndex); });
            player.addEventListener("click", (e) => {
                e.stopPropagation();
                if (this.isTogglingPlay) return;
                this.isTogglingPlay = true;
                setTimeout(() => { this.isTogglingPlay = false; }, 200);
                this.togglePlayPause(index as PlayerIndex);
            });
            player.addEventListener("dblclick", () => { void this.toggleFullscreen(); });
            player.addEventListener("play", () => {
                this.state.playing[index as PlayerIndex] = true;
                this.updatePlayPauseIcon(true);
            });
            player.addEventListener("playing", () => {
                if (this.state.active[index as PlayerIndex]) {
                    this.hideLoader();
                }
            });
            player.addEventListener("loadeddata", () => {
                if (this.state.active[index as PlayerIndex]) {
                    this.hideLoader();
                }
            });
            player.addEventListener("pause", () => {
                this.state.playing[index as PlayerIndex] = false;
                const anyActivePlaying = this.getVisibleActivePlayerIndexes()
                    .some((i) => !this.html.videoPlayers[i].paused);
                this.updatePlayPauseIcon(anyActivePlaying);
            });
            player.addEventListener("error", () => {
                const videoId = this.getPlayerVideoId(player);
                console.warn(`Player ${index} (videoId ${videoId}) error:`, player.error);
                if (this.state.active[index as PlayerIndex]) {
                    void this.handlePlayerEnded(index as PlayerIndex);
                }
            });
        });
    }

    private renderTagResults(tags: Tag[], advancedPanel: HTMLElement, searchInput: HTMLInputElement) {
        advancedPanel.innerHTML = "";
        const cleanTags = (tags || []).filter((t) => !this.state.isTagBlacklisted(t));
        if (cleanTags.length === 0) {
            const emptyNotice = document.createElement("div");
            emptyNotice.className = "col-span-2 text-center py-4 text-sm text-gray-400";
            emptyNotice.textContent = "No matching tags found";
            advancedPanel.appendChild(emptyNotice);
            return;
        }

        // Sort by how many videos have those tags (most videos first, then natural title)
        const sortedTags = [...cleanTags].sort((a, b) => {
            const countA = a.videoCount ?? 0;
            const countB = b.videoCount ?? 0;
            if (countB !== countA) return countB - countA;
            return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
        });

        sortedTags.forEach((tag) => {
            const card = document.createElement("div");
            card.className = "tag-card";
            card.dataset.tag = tag.title;
            const isActive = this.state.activeTags.get(1)?.includes(tag.title) ?? false;
            if (isActive) card.classList.add("active-tag");

            const defaultImg = `${config.thumbnailSourcePath}thumbnail.jpg`;
            const imgPath = `${config.thumbnailSourcePath}${encodeURIComponent(tag.title)}.jpg`;
            const img = new Image();
            img.onload = () => { card.style.backgroundImage = `url(${imgPath})`; };
            img.onerror = () => { card.style.backgroundImage = `url(${defaultImg})`; };
            img.src = imgPath;

            const title = document.createElement("div");
            title.className = "tag-card-title";
            title.textContent = tag.title + (tag.videoCount ? ` (${tag.videoCount})` : "");
            card.appendChild(title);

            const activeBadge = document.createElement("div");
            activeBadge.className = "tag-card-active-badge";
            activeBadge.textContent = "✓ Active";
            card.appendChild(activeBadge);

            // Corner "out" button leading to the Tag Page
            const outBtn = document.createElement("a");
            outBtn.href = `/tag/${encodeURIComponent(tag.title)}`;
            outBtn.className = "tag-card-out-btn";
            outBtn.title = `Open #${tag.title} page`;
            outBtn.innerHTML = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                    <polyline points="15 3 21 3 21 9"></polyline>
                    <line x1="10" y1="14" x2="21" y2="3"></line>
                </svg>
            `;
            outBtn.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                advancedPanel.classList.add("hidden");
                searchInput.blur();
                this.openTagPage(tag.title);
            });
            card.appendChild(outBtn);

            card.addEventListener("click", async (e) => {
                e.stopPropagation();
                advancedPanel.classList.add("hidden");
                searchInput.blur();
                await this.toggleTag(tag.title, true);
            });
            advancedPanel.appendChild(card);
        });
        advancedPanel.scrollTop = 0;
    }

    private async getVideoMetadata(videoId: number, refresh: boolean = false): Promise<VideoWithRelations | null> {
        if (!this.metadataCache.has(videoId) || refresh) {
            if (this.state.state == "new") {
                const newVideo = this.state?.newVideos?.find((video) => video.id === videoId) || null;
                this.metadataCache.set(videoId, Promise.resolve(newVideo));
            } else {
                const fromState = this.state.getVideoById(videoId);
                if (fromState && fromState.tags && fromState.tags.length > 0 && !refresh) {
                    this.metadataCache.set(videoId, Promise.resolve(fromState));
                } else {
                    this.metadataCache.set(
                        videoId,
                        this.api.fetchVideoMetadata(videoId).catch((error) => {
                            console.error(`Error fetching metadata for videoId ${videoId}:`, error);
                            return fromState ?? null;
                        }),
                    );
                }
            }
        }
        return this.metadataCache.get(videoId) ?? null;
    }

    private async waitForVideoReady(video: HTMLVideoElement): Promise<boolean> {
        if (!this.getPlayerVideoId(video)) return false;
        if (video.error) return false;
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return true;

        return new Promise<boolean>((resolve) => {
            const timeout = window.setTimeout(() => { cleanup(false); }, 3500);
            const cleanup = (result: boolean) => {
                window.clearTimeout(timeout);
                video.removeEventListener("canplay", handleReady);
                video.removeEventListener("loadeddata", handleReady);
                video.removeEventListener("playing", handleReady);
                video.removeEventListener("error", handleError);
                resolve(result);
            };
            const handleReady = () => cleanup(true);
            const handleError = () => cleanup(false);
            video.addEventListener("canplay", handleReady, { once: true });
            video.addEventListener("loadeddata", handleReady, { once: true });
            video.addEventListener("playing", handleReady, { once: true });
            video.addEventListener("error", handleError, { once: true });
        });
    }

    private async primePlayer(video: HTMLVideoElement): Promise<void> {
        const ready = await this.waitForVideoReady(video);
        if (!ready) return;
        try { await video.play(); video.pause(); video.currentTime = 0; }
        catch (error) { console.warn("Failed to prime queued video", error); }
    }

    private async handlePlayerEnded(playerIndex: PlayerIndex, isManualNavigation: boolean = false) {
        const section = (Math.floor(playerIndex / 2) + 1) as SectionId;
        if (this.pendingSwap[section]) return;
        this.pendingSwap[section] = true;

        try {
            const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
            const currentIndex = playerIndex;
            const currentPlayer = this.html.videoPlayers[currentIndex];

            // In watch single video mode (e.g. /watch/:id), loop the current video on natural end!
            if (!isManualNavigation && this.isWatchMode()) {
                currentPlayer.currentTime = 0;
                try {
                    await currentPlayer.play();
                } catch (e) {
                    console.warn("Watch mode loop replay error:", e);
                }
                this.pendingSwap[section] = false;
                return;
            }

            const nextIndex = currentIndex === frontIndex ? backIndex : frontIndex;
            const nextPlayer = this.html.videoPlayers[nextIndex];
            const finishedVideoId = this.getPlayerVideoId(currentPlayer);

            if (finishedVideoId) this.state.markVideoAsPlayed(finishedVideoId);

            let nextVideoId = this.getPlayerVideoId(nextPlayer);
            let ready = false;

            if (nextVideoId) {
                ready = await this.waitForVideoReady(nextPlayer);
            }

            while (!ready) {
                if (nextVideoId) {
                    console.warn(`Video ${nextVideoId} failed to load by link, trying next video...`);
                    this.state.markVideoAsPlayed(nextVideoId);
                }
                nextVideoId = await this.state.takeNextVideoId(section);
                if (nextVideoId === 0) {
                    if (this.state.multiSection) {
                        this.resetPlayer(nextPlayer);
                        return;
                    }
                    this.state.markEmpty();
                    this.showNoVideosBox();
                    return;
                }
                this.configurePlayer(nextPlayer, nextVideoId, "auto");
                ready = await this.waitForVideoReady(nextPlayer);
            }

            await this.playPlayer(nextPlayer, nextIndex);
            this.setSectionActivePlayer(section, nextIndex);
            this.state.playing[nextIndex] = true;
            this.updatePlayPauseIcon(true);
            currentPlayer.pause();

            this.state.recordPlayedVideo(nextVideoId, section);
            this.updateModelLockUi();

            if (!this.state.randomized && typeof window !== "undefined" && window.history?.replaceState) {
                if (window.location.pathname.startsWith("/watch/")) {
                    window.history.replaceState(null, "", `/watch/${nextVideoId}`);
                } else {
                    const currentUrl = new URL(window.location.href);
                    if (currentUrl.searchParams.has("id")) {
                        currentUrl.searchParams.set("id", String(nextVideoId));
                        window.history.replaceState(null, "", currentUrl.toString());
                    }
                }
            }

            this.getVideoMetadata(nextVideoId)
                .then((nextMetadata) => this.populateMetadataForm(section, nextMetadata))
                .catch((error) => { console.error("Failed to load next metadata:", error); });

            let upcomingVideoId = this.state.peekNextQueuedVideoId(nextVideoId, section);
            while (upcomingVideoId !== 0) {
                this.queuePlayer(currentPlayer, upcomingVideoId);
                const upcomingReady = await this.waitForVideoReady(currentPlayer);
                if (upcomingReady) break;
                console.warn(`Upcoming queued video ${upcomingVideoId} failed to load. Trying next...`);
                this.state.markVideoAsPlayed(upcomingVideoId);
                upcomingVideoId = this.state.computeNextVideoId(upcomingVideoId, section);
            }

            if (upcomingVideoId === 0) {
                this.resetPlayer(currentPlayer);
            }
        } catch (error) {
            console.error("Error during player swap:", error);
            this.showNoVideosBox();
        } finally {
            this.pendingSwap[section] = false;
        }
    }

    private async togglePlayPause(index: PlayerIndex, multi = false): Promise<void> {
        if (this.isModalOrOverlayActive()) return;
        const player = this.html.videoPlayers[index];
        if (!player || (!player.src && !this.getPlayerVideoId(player))) return;
        if (!player.paused) {
            player.pause();
            this.state.playing[index] = false;
            if (!multi) this.updatePlayPauseIcon(false);
            return;
        }
        await this.playPlayer(player, index);
    }

    private async populateMetadataForm(section: SectionId, video: VideoWithRelations | null): Promise<void> {
        if (!video) return;

        // If on watch route, dynamically update page title with current video title and models!
        if (typeof window !== "undefined" && window.location.pathname.startsWith("/watch/")) {
            const rawTitle = video.title?.trim() || "";
            const models = (Array.isArray(video.models) ? video.models : []).map(m => m.name?.trim()).filter(Boolean);
            if (rawTitle && models.length > 0) {
                document.title = `${rawTitle} - ${models.join(", ")} | ClipFlip`;
            } else if (rawTitle) {
                document.title = `${rawTitle} | ClipFlip`;
            } else if (models.length > 0) {
                document.title = `${models.join(", ")} - Watch Clip #${video.id} | ClipFlip`;
            } else {
                document.title = `Watch Video Clip #${video.id} | ClipFlip`;
            }
        }

        const safeTags = Array.isArray(video.tags) ? video.tags : [];
        const safeModels = (Array.isArray(video.models) ? video.models : []).filter(
            (model) => model.name && this.state.allModels.some((m) => m.name.toLowerCase() === model.name.toLowerCase())
        );

        const form = document.getElementById(`metaForm${section}`) as HTMLDivElement | null;
        if (!form) return;

        const metadataHeader = document.getElementById(`metadata-header-${section}`);

        if (this.state.state !== "new") {
            const oldFavoriteBtn = form.querySelector<HTMLButtonElement>(".favorite-btn");
            if (oldFavoriteBtn) {
                const favoriteBtn = oldFavoriteBtn.cloneNode(true) as HTMLButtonElement;
                oldFavoriteBtn.replaceWith(favoriteBtn);
                const heart = favoriteBtn.querySelector(".favorite-heart") as HTMLSpanElement;
                const count = favoriteBtn.querySelector(".favorite-count") as HTMLSpanElement;
                const currentCount = video.reactions?.length ?? 0;
                const userLiked = video.reactions?.some((r) => r.userId === this.user.currentUser?.id) ?? false;

                if (!userLiked) {
                    heart.textContent = "♡"; count.textContent = String(currentCount); favoriteBtn.classList.remove("active");
                } else {
                    heart.textContent = "♥"; count.textContent = String(currentCount); favoriteBtn.classList.add("active");
                }

                favoriteBtn.addEventListener("click", async () => {
                    if (!this.user.currentUser) {
                        this.user.promptLogin("Please sign in to like videos");
                        return;
                    }
                    try {
                        const data = await this.api.react(Number(video.id), "like");
                        const isActive = favoriteBtn.classList.contains("active");
                        if (isActive) { heart.textContent = "♡"; count.textContent = String(data.likes); favoriteBtn.classList.remove("active"); }
                        else { heart.textContent = "♥"; count.textContent = String(data.likes); favoriteBtn.classList.add("active"); }
                    } catch (error) { console.error("Favorite failed", error); }
                });
            }
        }

        form.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
            const key = input.dataset.key || input.name || input.placeholder;
            switch (key) {
                case "id": input.value = String(video.id); break;
                case "Title":
                case "title":
                    input.value = video.title ?? "";
                    input.dataset.originalTitle = (video.title ?? "").trim();
                    input.dataset.originalValue = (video.title ?? "").trim();
                    break;
                case "Studio":
                case "studio":
                    input.value = video.studio ?? "";
                    input.dataset.originalValue = (video.studio ?? "").trim();
                    break;
            }
        });

        this.html.metadata.renderModelEdit(
            section,
            safeModels,
            async (modelName: string) => {
                const currentNames = safeModels.map((m) => m.name).filter(Boolean);
                if (!currentNames.some((n) => n.toLowerCase() === modelName.toLowerCase())) {
                    currentNames.push(modelName);
                    const updated = await this.updateMeta(section, "models", currentNames);
                    await this.state.fetchAllModels();
                    if (updated) {
                        await this.populateMetadataForm(section, updated);
                    }
                    await this.handleModelBatchPrompt(video, currentNames);
                }
            },
            async (modelName: string) => {
                const currentNames = safeModels.map((m) => m.name).filter(Boolean);
                const filtered = currentNames.filter((n) => n.toLowerCase() !== modelName.toLowerCase());
                const updated = await this.updateMeta(section, "models", filtered);
                await this.state.fetchAllModels();
                if (updated) {
                    await this.populateMetadataForm(section, updated);
                }
                await this.handleModelBatchPrompt(video, filtered);
            }
        );

        const modelBar = this.html.metadata.modelBars[section];
        const modelDivider = this.html.metadata.modelDividers[section];
        if (modelBar) {
            modelBar.innerHTML = "";
            if (safeModels.length > 0) {
                modelBar.classList.remove("hidden");
                modelDivider?.classList.remove("hidden");
                for (const model of safeModels) {
                    if (!model.name) continue;
                    const isModelActive = this.state.state === "model" && this.state.activeModel?.toLowerCase() === model.name.toLowerCase();
                    const group = document.createElement("div");
                    group.className = `metadata-model-group${isModelActive ? " active" : ""}`;

                    const modelBtn = document.createElement("button");
                    modelBtn.type = "button";
                    modelBtn.className = "metadata-model-btn";
                    modelBtn.innerHTML = `👤 <span>${model.name}</span>`;
                    modelBtn.title = isModelActive ? "Model filter active (click to reset)" : `Filter and play all videos of ${model.name}`;
                    let isHandlingClick = false;
                    modelBtn.addEventListener("click", async () => {
                        if (isHandlingClick) return;
                        isHandlingClick = true;
                        try {
                            const isCurrentlyActive = this.state.state === "model" && this.state.activeModel?.toLowerCase() === model.name.toLowerCase();
                            if (isCurrentlyActive) {
                                // Turn filter OFF without reloading current video
                                this.state.state = "random";
                                this.state.activeModel = null;
                                this.state.randomized = true;
                                try { localStorage.setItem("clipflip_mode", "random"); } catch (_) {}
                                group.classList.remove("active");
                                modelBtn.title = `Filter and play all videos of ${model.name}`;

                                const metaTab = this.html.metadata.metaDataTabs[section];
                                if (metaTab) {
                                    metaTab.querySelectorAll(".metadata-tab").forEach(t => {
                                        if ((t as HTMLElement).dataset.mode === "random") t.classList.add("active");
                                        else t.classList.remove("active");
                                    });
                                }

                                const [frontIdx, backIdx] = this.getSectionPlayerIndexes(section);
                                const activeIdx = this.state.active[frontIdx] ? frontIdx : backIdx;
                                const queuedIdx = activeIdx === frontIdx ? backIdx : frontIdx;
                                const queuedPlayer = this.html.videoPlayers[queuedIdx];
                                const nextId = this.state.computeNextVideoId(video.id, section);
                                if (nextId) {
                                    this.queuePlayer(queuedPlayer, nextId);
                                }
                                this.updateModelLockUi();
                                return;
                            }

                            // Turn filter ON:
                            const isCurrentVideoOfModel = safeModels.some(
                                (m) => (m.name || "").trim().toLowerCase() === model.name.trim().toLowerCase()
                            );

                            if (isCurrentVideoOfModel) {
                                // Video already belongs to this model: DO NOT reload playback surface!
                                modelBar.querySelectorAll(".metadata-model-group").forEach((g) => g.classList.remove("active"));
                                group.classList.add("active");
                                modelBtn.title = "Model filter active (click to reset)";

                                const metaTab = this.html.metadata.metaDataTabs[section];
                                if (metaTab) {
                                    metaTab.querySelectorAll(".metadata-tab").forEach(t => t.classList.remove("active"));
                                }

                                this.state.state = "model";
                                this.state.activeModel = model.name;
                                this.state.randomized = false;
                                this.state.positions[section] = video.id;

                                // Fetch model clips in background to prime the sequence
                                await this.state.fetchModelVideos(model.name);
                                this.state.positions[section] = video.id;

                                // Pre-queue next model clip in the inactive player
                                const [frontIdx, backIdx] = this.getSectionPlayerIndexes(section);
                                const activeIdx = this.state.active[frontIdx] ? frontIdx : backIdx;
                                const queuedIdx = activeIdx === frontIdx ? backIdx : frontIdx;
                                const queuedPlayer = this.html.videoPlayers[queuedIdx];
                                const nextModelVideoId = this.state.computeNextVideoId(video.id, section);
                                if (nextModelVideoId && nextModelVideoId !== 0) {
                                    this.queuePlayer(queuedPlayer, nextModelVideoId);
                                }
                                this.updateModelLockUi();
                            } else {
                                await this.switchMode("model", model.name);
                            }
                        } finally {
                            isHandlingClick = false;
                        }
                    });

                    const pageBtn = document.createElement("a");
                    pageBtn.href = `/model/${encodeURIComponent(model.name.trim())}`;
                    pageBtn.className = "metadata-model-page-btn";
                    pageBtn.innerHTML = `⊞ Page`;
                    pageBtn.title = `View all clips of ${model.name} in grid`;
                    pageBtn.addEventListener("click", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this.openModelPage(model.name);
                    });

                    group.append(modelBtn, pageBtn);
                    modelBar.appendChild(group);

                    // Source link
                    const rawSource = video.source || model.source;
                    const fallbackSource = `https://www.redgifs.com/users/${encodeURIComponent(model.name.trim().toLowerCase().replace(/\s+/g, ''))}`;
                    const sourceUrl = (rawSource && rawSource.trim().length > 0) ? rawSource.trim() : fallbackSource;

                    const sourceLink = document.createElement("a");
                    sourceLink.className = "metadata-source-link";
                    sourceLink.href = sourceUrl;
                    sourceLink.target = "_blank";
                    sourceLink.rel = "noopener noreferrer";
                    sourceLink.title = `Source external website: ${sourceUrl}`;
                    sourceLink.innerHTML = `<span>Source ↗</span>`;
                    modelBar.appendChild(sourceLink);
                }
            } else {
                modelBar.classList.add("hidden");
                modelDivider?.classList.add("hidden");
            }
        }

        const handleNextClip = () => {
            if (this.state.active[0]) this.handlePlayerEnded(0 as PlayerIndex);
            else if (this.state.active[1]) this.handlePlayerEnded(1 as PlayerIndex);
        };

        const oldRemoveBtn = form.querySelector(".remove-clip-btn") as HTMLButtonElement | null;
        if (oldRemoveBtn) {
            const removeBtn = oldRemoveBtn.cloneNode(true) as HTMLButtonElement;
            oldRemoveBtn.replaceWith(removeBtn);
            removeBtn.onclick = async () => {
                if (!confirm("Delete this clip?")) return;
                try { await this.api.removeVideo(video.id); this.state.newVideos = this.state.newVideos?.filter((v) => v.id !== video.id) ?? null; handleNextClip(); }
                catch (error) { alert("Failed to delete clip"); console.error("Delete failed", error); }
            };
        }

        const oldSaveBtn = form.querySelector(".add-clip-btn") as HTMLButtonElement | null;
        if (oldSaveBtn) {
            const saveBtn = oldSaveBtn.cloneNode(true) as HTMLButtonElement;
            oldSaveBtn.replaceWith(saveBtn);
            saveBtn.onclick = async () => {
                try { await this.api.saveVideo(video.id); this.state.newVideos = this.state.newVideos?.filter((v) => v.id !== video.id) ?? null; handleNextClip(); }
                catch (error) { alert("Failed to save clip"); console.error("Save failed", error); }
            };
        }

        const tagsWrapper = this.html.videoTagsContainers[section];
        if (!tagsWrapper) return;

        await this.html.renderTags(
            tagsWrapper, safeTags, section, video.id,
            (tag: string, _active: boolean, s?: SectionId) => this.toggleTag(tag, true, s ?? section),
            this.removeTag.bind(this),
            async (tagTitle: string, tagId?: number) => {
                const updated = await this.updateMeta(section, "tag", tagTitle, tagId);
                if (updated) {
                    if (tagTitle && !this.state.allTags.some((t) => (t?.title || "").toLowerCase() === tagTitle.toLowerCase())) {
                        const newTagObj = updated.tags?.find((t) => (t?.title || "").toLowerCase() === tagTitle.toLowerCase()) || { id: tagId ?? 0, title: tagTitle };
                        this.state.allTags.push(newTagObj);
                    }
                    await this.populateMetadataForm(section, updated);
                }
            }
        );

        if (this.lastPopulatedVideoId.get(section) !== video.id) {
            this.lastPopulatedVideoId.set(section, video.id);
            this.pendingSuggestedTags.set(section, new Set());
        }

        const suggestedWrapper = this.html.suggestedTagsContainers[section];
        const suggestedBox = this.html.suggestedTagsBoxes[section];
        if (suggestedWrapper && suggestedBox) {
            const rawTitle = (video.title || "").trim();
            if (rawTitle) {
                const pending = this.pendingSuggestedTags.get(section) || new Set();
                void this.api.fetchTagsByTitle(rawTitle).then((suggestedTags) => {
                    if (this.lastPopulatedVideoId.get(section) !== video.id) return;
                    this.html.renderSuggestedTags(
                        suggestedWrapper,
                        suggestedBox,
                        suggestedTags,
                        safeTags,
                        pending,
                        async (tagTitle: string, tagId?: number) => {
                            const updated = await this.updateMeta(section, "tag", tagTitle, tagId);
                            if (updated) {
                                if (tagTitle && !this.state.allTags.some((t) => (t?.title || "").toLowerCase() === tagTitle.toLowerCase())) {
                                    const newTagObj = updated.tags?.find((t) => (t?.title || "").toLowerCase() === tagTitle.toLowerCase()) || { id: tagId ?? 0, title: tagTitle };
                                    this.state.allTags.push(newTagObj);
                                }
                                await this.populateMetadataForm(section, updated);
                            }
                        }
                    );
                });
            } else {
                suggestedBox.classList.add("hidden");
                suggestedWrapper.innerHTML = "";
            }
        }
    }

    private async tryPreserveCurrentVideoOnTagChange(section: SectionId): Promise<boolean> {
        const activeTags = this.state.activeTags.get(section) ?? [];
        if (activeTags.length === 0) return false;

        const defaultPool = this.state.allVideos && this.state.allVideos.length > 0 ? this.state.allVideos : this.state.taggedVideos;
        const pool = this.state.multiSection
            ? (this.state.taggedVideosBySection.get(section) ?? defaultPool)
            : this.state.taggedVideos;
        if (!pool || pool.length === 0) return false;

        const activeIndex = this.getActiveIndexForSection(section);
        const currentPlayer = this.html.videoPlayers[activeIndex];
        const currentVideoId = this.getPlayerVideoId(currentPlayer);
        if (!currentVideoId) return false;

        const currentMetadata = await this.getVideoMetadata(currentVideoId);
        if (!currentMetadata) return false;

        const currentTagTitles = new Set((currentMetadata.tags ?? []).map((tag) => tag.title));
        const matchesAllActiveTags = activeTags.every((tag) => currentTagTitles.has(tag));
        if (!matchesAllActiveTags) return false;

        const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section);
        const inactiveIndex = activeIndex === frontIndex ? backIndex : frontIndex;
        const inactivePlayer = this.html.videoPlayers[inactiveIndex];
        const played = this.state.getPlayedVideos();

        const queuedCandidates = pool
            .map((video) => video.id)
            .filter((id) => id !== currentVideoId && !played.has(id));

        if (queuedCandidates.length > 0) await this.queuePlayer(inactivePlayer, queuedCandidates[0]);
        else this.resetPlayer(inactivePlayer);

        this.state.positions[section] = queuedCandidates[1] ?? 0;
        this.setSectionActivePlayer(section, activeIndex);
        await this.populateMetadataForm(section, currentMetadata);
        return true;
    }

    private async removeTag(tag: Tag, videoId?: number) {
        if (!videoId) return;
        try {
            await this.api.removeTag(videoId, tag.title);
            this.metadataCache.delete(videoId);
            const currentVideo = this.state.getVideoById(videoId);
            if (currentVideo && Array.isArray(currentVideo.tags)) {
                currentVideo.tags = currentVideo.tags.filter((t) => t.title !== tag.title);
                this.state.updateVideoInState(currentVideo);
            }
        } catch (error) { console.error("Failed to delete tag", error); }
    }

    showNoVideosBox() {
        this.hideLoader();
        this.state.advancedMode = false;
        this.html.videoPlayers.forEach((player) => { this.resetPlayer(player); });

        const box = document.getElementById("no-videos-box") as HTMLDivElement | null;
        const title = document.getElementById("no-videos-title") as HTMLParagraphElement | null;
        const tagsBox = document.getElementById("active-tags") as HTMLDivElement | null;
        const resetWrapper = document.getElementById("reset-section") as HTMLDivElement | null;
        const resetInfo = resetWrapper?.querySelector(".reset-info") as HTMLParagraphElement | null;
        const resetBtn = resetWrapper?.querySelector("#reset-btn") as HTMLButtonElement | null;

        if (!box || !tagsBox || !resetWrapper || !resetInfo || !resetBtn) return;

        // Ensure primary metadata form remains visible on top so user can switch tabs
        const metaForm1 = document.getElementById("metaForm1");
        if (metaForm1) {
            this.html.metadata.metaVisible[1] = true;
            this.html.metadata.setMetadataVisibility(metaForm1, true);
            this.html.updateMetadataButton(true);
        }

        tagsBox.innerHTML = "";
        const activeTagList = this.state.activeTags.get(1) ?? [];

        if (this.state.state === "new") {
            if (title) title.innerHTML = "No new clips waiting for review.<br><span class='text-sm text-gray-400'>Crawl or upload new clips to review and tag them here.</span>";
            resetWrapper.style.display = "none";
        } else if (this.state.state === "liked" || this.state.state === "favorite") {
            if (title) title.innerHTML = "No liked videos yet.<br><span class='text-sm text-gray-400'>Click the heart or thumbs-up icon on any clip to save it to your favorites.</span>";
            resetWrapper.style.display = "none";
        } else if (activeTagList.length > 0) {
            if (title) title.innerHTML = "No more videos found for selected tags.<br>Select a tag below to remove it.";
            const uniqueTags = [...new Set(activeTagList)].map((title) => ({ title }));
            void this.html.renderTags(tagsBox, uniqueTags, 1, undefined, async (tag) => {
                box.setAttribute("hidden", "");
                await this.toggleTag(tag, true);
            });
            resetWrapper.style.display = "block";
        } else {
            if (this.state.getPlayedVideos().size > 0) {
                if (title) title.innerHTML = "You have watched all available videos.<br>Reset your progress to clear cached data and watch everything again.";
                resetWrapper.style.display = "block";
            } else {
                if (title) title.innerHTML = "No videos found.";
                resetWrapper.style.display = "none";
            }
        }

        resetInfo.textContent = "You have watched all available videos. Reset your progress to clear cached data and watch everything again.";
        resetBtn.onclick = async () => {
            resetBtn.disabled = true;
            resetBtn.textContent = "Resetting...";
            box.setAttribute("hidden", "");
            await this.state.resetVideoProgress();
            this.metadataCache.clear();
            void this.loadVideos();
        };

        box.classList.remove("items-center");
        box.classList.add("flex", "flex-col");
        box.removeAttribute("hidden");
    }

    async toggleTag(tag: string, reset = true, targetSection?: SectionId): Promise<void> {
        const section: SectionId = (this.state.multiSection && targetSection)
            ? targetSection
            : (this.state.multiSection ? this.focusedSection : 1);

        if (this.state.multiSection) {
            // ONLY toggle for this specific screen/section
            const currentTags = this.state.activeTags.get(section) || [];
            const index = currentTags.indexOf(tag);
            if (index >= 0) {
                currentTags.splice(index, 1);
            } else {
                currentTags.push(tag);
            }
            this.state.activeTags.set(section, currentTags);

            // Update active styles ONLY for tag buttons in this section
            document.querySelectorAll<HTMLButtonElement>(`.tag-button.section-tag-${section}`).forEach((btn) => {
                const btnTag = btn.dataset.tag;
                const isActive = !!btnTag && (this.state.activeTags.get(section)?.includes(btnTag) ?? false);
                btn.classList.toggle("active-tag", isActive);
                btn.setAttribute("aria-pressed", String(isActive));
            });

            if (!reset) return;

            const activeIndex = this.getActiveIndexForSection(section);
            const activePlayer = this.html.videoPlayers[activeIndex];
            const currentVideoId = this.getPlayerVideoId(activePlayer);
            if (currentVideoId) {
                this.metadataCache.delete(currentVideoId);
            }

            await this.state.fetchVideosByTags(section);

            if (await this.tryPreserveCurrentVideoOnTagChange(section)) {
                return;
            }

            // Only reload the targeted section!
            const secRev = ++this.sectionLoadRevision[section];
            await this.loadSection(section, secRev);
        } else {
            // Single-screen mode: toggle for section 1
            const currentTags = this.state.activeTags.get(1) || [];
            const index = currentTags.indexOf(tag);
            if (index >= 0) {
                currentTags.splice(index, 1);
            } else {
                currentTags.push(tag);
            }
            this.state.activeTags.set(1, currentTags);

            document.querySelectorAll<HTMLButtonElement>(".tag-button").forEach((btn) => {
                const btnTag = btn.dataset.tag;
                const btnSection = (Number(btn.dataset.section) || 1) as SectionId;
                const isActive = !!btnTag && (this.state.activeTags.get(btnSection)?.includes(btnTag) ?? false);
                btn.classList.toggle("active-tag", isActive);
                btn.setAttribute("aria-pressed", String(isActive));
            });

            document.querySelectorAll<HTMLElement>(".tag-card").forEach((card) => {
                const cardTag = card.dataset.tag;
                const isActive = !!cardTag && (this.state.activeTags.get(1)?.includes(cardTag) ?? false);
                card.classList.toggle("active-tag", isActive);
            });

            if (!reset) return;

            this.state.resetHistory();
            this.showLoader();
            this.state.clearEmptyState();
            this.html.hideNoVideosBox();
            this.metadataCache.clear();
            await this.state.fetchVideosByTags(1);
            if (await this.tryPreserveCurrentVideoOnTagChange(1)) {
                this.hideLoader();
                return;
            }
            await this.loadVideos();
        }
    }

    async fetchVideos(query?: string): Promise<Video[]> {
        return this.api.fetchVideos(query);
    }

    private getActiveIndexForSection(section: number): PlayerIndex {
        const [frontIndex, backIndex] = this.getSectionPlayerIndexes(section as SectionId);
        return this.state.active[frontIndex] ? frontIndex : backIndex;
    }

    private async updateMeta(section: SectionId, key: string, value: string | string[], tagId?: number): Promise<VideoWithRelations | null> {
        const activeIndex = this.getActiveIndexForSection(section);
        const video = this.html.videoPlayers[activeIndex];
        const videoId = video.getAttribute("data-video-id");
        if (!videoId) { console.error(`Extracted video ID is empty for video at index ${activeIndex}`); return null; }

        const payload: UpdateVideoPayload = { id: videoId };
        if (key === "title") payload.title = value;
        else if (key === "models") payload.models = value;
        else if (key === "studio") payload.studio = value;
        else if (key === "source") payload.source = typeof value === "string" ? value : value[0];
        else if (key === "tag") payload.tag = { id: tagId, title: value };

        try {
            const updated = await this.api.updateVideo(payload);
            const numId = Number(videoId);
            this.metadataCache.delete(numId);
            if (updated) {
                this.state.updateVideoInState(updated);
                this.metadataCache.set(numId, Promise.resolve(updated));
                return updated;
            }
            return this.getVideoMetadata(numId, true);
        } catch (error) {
            console.error(`Failed to update metadata for video ${activeIndex}:`, error);
            return null;
        }
    }

    private async handleTitleBlur(section: SectionId, input: HTMLInputElement, newTitle: string) {
        const originalTitle = (input.dataset.originalTitle || "").trim();

        // 1. Update the current clip with the new title
        const updated = await this.updateMeta(section, "title", newTitle);
        input.dataset.originalTitle = newTitle;
        input.dataset.originalValue = newTitle;

        // 2. Ask if user wants to update other clips that had originalTitle
        if (originalTitle && originalTitle.toLowerCase() !== newTitle.toLowerCase()) {
            const confirmed = await this.showConfirmDialog({
                title: "Update other clips?",
                message: `Do you want to update all other clips that had the title "${originalTitle}" to "${newTitle}"?`,
                confirmText: "Update All",
                cancelText: "Only This Clip",
            });

            if (confirmed) {
                try {
                    const res = await this.api.batchUpdateByTitle({
                        oldTitle: originalTitle,
                        newTitle: newTitle,
                    });
                    if (res && res.updatedCount > 0) {
                        this.state.batchUpdateVideosInState(
                            (v) => (v.title || "").trim().toLowerCase() === originalTitle.toLowerCase(),
                            { title: newTitle }
                        );
                        this.showToast(`Updated ${res.updatedCount} clips with new title!`);
                    }
                } catch (err) {
                    console.error("Batch title update failed", err);
                }
            }
        }
    }

    private async handleModelBatchPrompt(video: VideoWithRelations, newModelNames: string[]) {
        const clipTitle = (video.title || "").trim();
        if (!clipTitle) return;

        const confirmed = await this.showConfirmDialog({
            title: "Update models for other clips?",
            message: `Do you want to update models for all other clips with title "${clipTitle}"?`,
            confirmText: "Update All",
            cancelText: "Only This Clip",
        });

        if (confirmed) {
            try {
                const res = await this.api.batchUpdateByTitle({
                    title: clipTitle,
                    models: newModelNames,
                });
                if (res && res.updatedCount > 0) {
                    const modelObjects = newModelNames.map((name) => ({ id: 0, name }));
                    this.state.batchUpdateVideosInState(
                        (v) => (v.title || "").trim().toLowerCase() === clipTitle.toLowerCase(),
                        { models: modelObjects }
                    );
                    this.showToast(`Updated models for ${res.updatedCount} clips!`);
                }
            } catch (err) {
                console.error("Batch model update failed", err);
            }
        }
    }

    public showConfirmDialog(options: {
        title: string;
        message: string;
        confirmText?: string;
        cancelText?: string;
    }): Promise<boolean> {
        return new Promise((resolve) => {
            document.querySelector(".cf-confirm-modal")?.remove();

            const modal = document.createElement("div");
            modal.className = "cf-confirm-modal";

            modal.innerHTML = `
                <div class="cf-confirm-backdrop"></div>
                <div class="cf-confirm-box" role="dialog" aria-modal="true">
                    <div class="cf-confirm-header">
                        <span class="cf-confirm-icon">⚡</span>
                        <h3 class="cf-confirm-title">${this.escapeHtml(options.title)}</h3>
                    </div>
                    <p class="cf-confirm-message">${this.escapeHtml(options.message)}</p>
                    <div class="cf-confirm-actions">
                        <button type="button" class="cf-confirm-btn cf-confirm-cancel">${this.escapeHtml(options.cancelText || "Cancel")}</button>
                        <button type="button" class="cf-confirm-btn cf-confirm-accept">${this.escapeHtml(options.confirmText || "Confirm")}</button>
                    </div>
                </div>
            `;

            const cleanup = (result: boolean) => {
                document.removeEventListener("keydown", onKeyDown);
                modal.classList.add("cf-fade-out");
                setTimeout(() => modal.remove(), 200);
                resolve(result);
            };

            const onKeyDown = (e: KeyboardEvent) => {
                if (e.key === "Escape") cleanup(false);
                else if (e.key === "Enter") cleanup(true);
            };

            document.addEventListener("keydown", onKeyDown);

            modal.querySelector(".cf-confirm-backdrop")?.addEventListener("click", () => cleanup(false));
            modal.querySelector(".cf-confirm-cancel")?.addEventListener("click", () => cleanup(false));
            modal.querySelector(".cf-confirm-accept")?.addEventListener("click", () => cleanup(true));

            document.body.appendChild(modal);
        });
    }

    public showToast(message: string) {
        document.querySelectorAll(".cf-toast").forEach((t) => t.remove());
        const toast = document.createElement("div");
        toast.className = "cf-toast";
        toast.textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => {
            toast.classList.add("cf-toast-hide");
            setTimeout(() => toast.remove(), 300);
        }, 3200);
    }

    private escapeHtml(str: string): string {
        const div = document.createElement("div");
        div.textContent = str;
        return div.innerHTML;
    }

    public setModelPage(page: ModelPage) {
        this.modelPage = page;
    }

    public openModelPage(modelName: string) {
        this.modelPage?.open(modelName);
    }

    public updateModelLockUi() {
        let lockIndicator = document.getElementById("model-lock-indicator");
        if (!lockIndicator) {
            lockIndicator = document.createElement("div");
            lockIndicator.id = "model-lock-indicator";
            lockIndicator.className = "model-lock-indicator hidden";
            document.getElementById("app-root")?.appendChild(lockIndicator);
        }

        const isModel = this.state.state === "model" && !!this.state.activeModel;
        if (!isModel) {
            lockIndicator.classList.add("hidden");
            return;
        }

        const modelName = this.state.activeModel || "";
        const pool = this.state.modelVideos || [];
        const section = (this.state.multiSection ? this.focusedSection : 1) as SectionId;
        const currentId = this.state.positions[section] || 0;
        const currentIdx = pool.findIndex((v) => v.id === currentId);
        const posText = pool.length > 0
            ? `${currentIdx >= 0 ? currentIdx + 1 : 1}/${pool.length}`
            : "";

        lockIndicator.innerHTML = `
            <div class="model-lock-badge" id="model-lock-badge">
                <span class="model-lock-icon" title="Model Lock Active">🔒</span>
                <button type="button" class="model-lock-name-btn" id="model-lock-name-btn" title="View all clips for ${this.escapeHtml(modelName)}">
                    ${this.escapeHtml(modelName)}
                </button>
                ${posText ? `<span class="model-lock-pos">${posText}</span>` : ""}
                <span class="model-lock-step-hint" title="Swipe horizontal: 1 scene · Swipe vertical: 10 scenes">↔ 1 · ↕ 10</span>
                <button type="button" class="model-lock-exit-btn" id="model-lock-exit-btn" title="Exit Model Mode and return to random feed">
                    ✕ Exit
                </button>
            </div>
        `;

        lockIndicator.classList.remove("hidden");

        const exitBtn = lockIndicator.querySelector("#model-lock-exit-btn") as HTMLButtonElement | null;
        if (exitBtn) {
            exitBtn.onclick = (e) => {
                e.stopPropagation();
                void this.exitModelMode();
            };
        }

        const nameBtn = lockIndicator.querySelector("#model-lock-name-btn") as HTMLButtonElement | null;
        if (nameBtn) {
            nameBtn.onclick = (e) => {
                e.stopPropagation();
                this.modelPage?.open(modelName);
            };
        }
    }

    public async exitModelMode() {
        await this.switchMode("random");
    }

    public setTagPage(page: TagPage) {
        this.tagPage = page;
    }

    public openTagPage(tagName: string) {
        this.tagPage?.open(tagName);
    }

    public async playFromTag(tagName: string, startVideoId?: number) {
        this.state.resetActiveTags();
        this.state.activeTags.set(1, [tagName]);
        this.state.state = "random";
        this.state.randomized = false;
        this.showLoader(`Loading #${tagName} clips...`);
        await this.state.fetchVideosByTags(1);
        if (startVideoId) {
            this.state.positions = {
                1: startVideoId,
                2: startVideoId,
                3: startVideoId,
                4: startVideoId,
            };
        }
        this.html.init();
        this.html.metadata.init();
        this.attachMetadataTabListeners();
        await this.loadVideos(true);
    }

    public async switchMode(
        mode: "random" | "trending" | "lowest" | "liked" | "new" | "favorite" | "model",
        modelName?: string,
        startVideoId?: number
    ) {
        const normalizedMode = mode === "favorite" ? "liked" : mode;
        if ((this.state.state === normalizedMode && normalizedMode !== "model") || this.isSwitchingMode) return;
        if (this.state.state === "model" && normalizedMode === "model" && this.state.activeModel === modelName && !startVideoId) return;
        this.isSwitchingMode = true;

        if (typeof window !== "undefined" && window.history?.replaceState) {
            if (window.location.pathname.startsWith("/watch/")) {
                window.history.replaceState(null, "", "/");
            } else {
                const currentUrl = new URL(window.location.href);
                if (currentUrl.searchParams.has("id")) {
                    currentUrl.searchParams.delete("id");
                    window.history.replaceState(null, "", currentUrl.pathname + (currentUrl.search || ""));
                }
            }
        }

        // Reset loop attribute on players when leaving watch single video mode
        this.html.videoPlayers.forEach((p) => {
            p.loop = false;
        });

        this.showLoader(
            normalizedMode === "trending"
                ? "Loading trending videos..."
                : normalizedMode === "lowest"
                ? "Loading oldest clips..."
                : normalizedMode === "liked"
                ? "Loading liked videos..."
                : normalizedMode === "new"
                ? "Loading new clips..."
                : normalizedMode === "model"
                ? `Loading ${modelName || "model"} clips...`
                : "Loading videos..."
        );

        this.state.resetHistory();
        this.state.state = normalizedMode;
        if (normalizedMode !== "model") {
            try {
                localStorage.setItem("clipflip_mode", normalizedMode);
            } catch (_) {}
        }
        this.metadataCache.clear();
        this.resetPlaybackSurface();

        try {
            switch (normalizedMode) {
                case "random":
                    this.state.activeModel = null;
                    this.state.randomized = true;
                    this.state.endIndex = config.defaultEndIndex;
                    const pool = this.state.taggedVideos && this.state.taggedVideos.length > 0 ? this.state.taggedVideos : null;
                    const randomStartId = pool
                        ? pool[Math.floor(Math.random() * pool.length)].id
                        : this.state.randomInRange(1, this.state.endIndex);
                    this.state.positions = { 1: randomStartId, 2: randomStartId, 3: randomStartId, 4: randomStartId };
                    break;
                case "lowest":
                    this.state.activeModel = null;
                    this.state.randomized = false;
                    await this.state.fetchLowestVideos();
                    break;
                case "trending":
                    this.state.activeModel = null;
                    this.state.randomized = false;
                    await this.state.fetchTrendingVideos();
                    break;
                case "liked":
                    this.state.activeModel = null;
                    this.state.randomized = false;
                    await this.state.fetchLikedVideos(this.user.getId());
                    break;
                case "new":
                    this.state.activeModel = null;
                    this.state.randomized = false;
                    await this.state.fetchNewVideos();
                    break;
                case "model":
                    this.state.randomized = false;
                    const targetModel = modelName || this.state.activeModel || "";
                    await this.state.fetchModelVideos(targetModel);
                    if (startVideoId) {
                        this.state.positions = {
                            1: startVideoId,
                            2: startVideoId,
                            3: startVideoId,
                            4: startVideoId,
                        };
                    }
                    break;
            }
            this.html.init();
            this.html.metadata.init();
            this.attachMetadataTabListeners();
            await this.loadVideos(true);
            this.updateModelLockUi();
        } finally {
            this.isSwitchingMode = false;
        }
    }
}

export default Players;
