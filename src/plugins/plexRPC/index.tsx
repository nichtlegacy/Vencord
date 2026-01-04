/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2025
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Activity, ActivityAssets } from "@vencord/discord-types";
import { ActivityFlags, ActivityType } from "@vencord/discord-types/enums";
import { ApplicationAssetUtils, FluxDispatcher } from "@webpack/common";

import { PlexSettings } from "./PlexSettings";

// Discord Application ID for Plex RPC
// Defaults to a simplified setup step, but user must provide it
const DEFAULT_APP_ID = "0";

const logger = new Logger("PlexRPC");
const Native = (VencordNative.pluginHelpers as any).PlexRPC as PluginNative<typeof import("./native")>;

// PlexMetadata removed (merged into PlexSession)

interface PlexSession {
    User?: { title?: string; };
    Player?: { state?: string; };
    viewOffset?: number;
    duration?: number;
    Genre?: Array<{ tag: string; }>;
    // Metadata properties (flattened)
    type?: string;
    title?: string;
    grandparentTitle?: string;
    parentTitle?: string;
    year?: number;
    grandparentYear?: number;
    originallyAvailableAt?: string; // Episode air date (e.g., "2024-01-15")
    parentIndex?: number;
    index?: number;
    thumb?: string;
    ratingKey?: string;
    grandparentRatingKey?: string; // Series ratingKey for fetching series metadata
    // Plex API returns guids in different property names depending on version
    Guid?: Array<{ id?: string; }>;
    guids?: Array<{ id?: string; }>;
    guid?: Array<{ id?: string; }>;
    grandparentThumb?: string;
    parentThumb?: string;
}

// Settings
// Settings - use COMPONENT type to render custom UI, with hidden settings for data storage
export const settings = definePluginSettings({
    // Main settings UI component
    settingsUI: {
        type: OptionType.COMPONENT,
        description: "",
        component: PlexSettings,
    },

    // Hidden settings for data storage (managed by PlexSettings component)
    enabled: {
        description: "Enable Plex Rich Presence",
        type: OptionType.BOOLEAN,
        default: true,
        hidden: true,
    },
    appID: {
        description: "Discord Application ID",
        type: OptionType.STRING,
        default: "",
        hidden: true,
    },
    serverUrl: {
        description: "Plex Server URL",
        type: OptionType.STRING,
        default: "",
        hidden: true,
    },
    plexToken: {
        description: "Plex Authentication Token",
        type: OptionType.STRING,
        default: "",
        hidden: true,
    },
    username: {
        description: "Plex Username",
        type: OptionType.STRING,
        default: "",
        hidden: true,
    },
    buttonsEnabled: {
        description: "Show buttons for IMDb/TMDB",
        type: OptionType.BOOLEAN,
        default: true,
        hidden: true,
    },
    enabledMediaTypes: {
        description: "Show presence for these media types",
        type: OptionType.SELECT,
        options: [
            { label: "All media types", value: "all", default: true },
            { label: "Movies and TV only", value: "video" },
            { label: "Music only", value: "music" },
        ],
        hidden: true,
    },
    showDuration: {
        description: "Show duration",
        type: OptionType.BOOLEAN,
        default: true,
        hidden: true,
    },
    showGenres: {
        description: "Show genres",
        type: OptionType.BOOLEAN,
        default: true,
        hidden: true,
    },
    showYear: {
        description: "Show release year",
        type: OptionType.BOOLEAN,
        default: true,
        hidden: true,
    },
    showPosters: {
        description: "Show media posters",
        type: OptionType.BOOLEAN,
        default: true,
        hidden: true,
    },
    progressMode: {
        description: "Time display mode",
        type: OptionType.SELECT,
        options: [
            { label: "Progress Bar", value: "bar", default: true },
            { label: "Elapsed Time", value: "elapsed" },
            { label: "Hidden", value: "off" },
        ],
        hidden: true,
    },
    imgurClientId: {
        description: "Imgur Client ID",
        type: OptionType.STRING,
        default: "",
        hidden: true,
    },
});

// Cache for Discord asset IDs (Litterbox URL -> mp:external/... format)
// Avoids calling fetchAssetIds on every presence update
const discordAssetCache = new Map<string, string>();
const MAX_ASSET_CACHE_SIZE = 100;

// Helper: Get Discord application asset (with caching)
async function getApplicationAsset(key: string): Promise<string> {
    // Check cache first
    const cached = discordAssetCache.get(key);
    if (cached) {
        return cached;
    }

    // All URLs (including external http URLs) must go through fetchAssetIds
    // Discord converts external URLs to mp:external/... format via their proxy
    const appId = settings.store.appID || DEFAULT_APP_ID;
    const assetId = (await ApplicationAssetUtils.fetchAssetIds(appId, [key]))[0];

    // Cache the result (with size limit)
    if (discordAssetCache.size >= MAX_ASSET_CACHE_SIZE) {
        // Remove oldest entry
        const oldestKey = discordAssetCache.keys().next().value;
        if (oldestKey) discordAssetCache.delete(oldestKey);
    }
    discordAssetCache.set(key, assetId);

    return assetId;
}


// Helper: Set Discord activity
function setActivity(activity: Activity | null) {
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        activity,
        socketId: "PlexRPC",
    });
}

// Helper: Extract IMDb and TMDB IDs from Plex GUIDs
function extractGuids(session: PlexSession): { imdbId?: string; tmdbId?: string; } {
    // Try both property names (Guid and guids) as Plex API varies
    // Also try lowercase 'guid' as some Plex versions use that
    const guids = session.Guid || session.guids || session.guid || [];

    let imdbId: string | undefined;
    let tmdbId: string | undefined;

    for (const guid of guids) {
        if (!guid.id) continue;

        // IMDb patterns: imdb://tt123456 or com.plexapp.agents.imdb://tt123456
        const imdbMatch = guid.id.match(/(?:imdb:\/\/|agents\.imdb:\/\/)([tt0-9]+)/);
        if (imdbMatch) {
            imdbId = imdbMatch[1];
        }

        // TMDB patterns: tmdb://12345 or com.plexapp.agents.themoviedb://12345
        const tmdbMatch = guid.id.match(/(?:tmdb:\/\/|themoviedb:\/\/)(\d+)/);
        if (tmdbMatch) {
            tmdbId = tmdbMatch[1];
        }
    }

    return { imdbId, tmdbId };
}

// Helper: Format time in MM:SS or HH:MM:SS
function formatTime(milliseconds: number): string {
    const totalSeconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
    }
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

// Helper: Format duration like "2 hr 15 min"
function formatRuntime(milliseconds: number): string {
    const totalMinutes = Math.floor(milliseconds / 1000 / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    const parts: string[] = [];
    if (hours > 0) parts.push(`${hours} hr`);
    if (minutes > 0 || parts.length === 0) parts.push(`${minutes} min`);

    return parts.join(" ");
}

// Helper: Build activity for current session
async function buildActivity(session: PlexSession): Promise<Activity | null> {
    const {
        serverUrl, plexToken, enabledMediaTypes, buttonsEnabled, appID,
        showDuration, showGenres, showYear, showPosters, progressMode,
        imgurClientId
    } = settings.store;

    if (!serverUrl || !plexToken) return null;

    // In Plex API JSON, the session object itself contains the metadata properties
    const metadata = session;
    if (!metadata || !metadata.type) return null;

    const mediaType = metadata.type;
    const playerState = session.Player?.state || "playing";
    const viewOffset = session.viewOffset || 0;
    const duration = session.duration || 0;

    // Check if media type is enabled
    if (enabledMediaTypes === "video" && mediaType === "track") return null;
    if (enabledMediaTypes === "music" && (mediaType === "movie" || mediaType === "episode")) return null;

    const activityType = mediaType === "track" ? ActivityType.LISTENING : ActivityType.WATCHING;
    const isPaused = playerState === "paused";

    // Pre-fetch metadata for movies/episodes (used for year and buttons)
    // This avoids duplicate API calls later
    let fetchedMetadata: any = null;
    if (mediaType === "movie" || mediaType === "episode") {
        const metadataKey = mediaType === "episode"
            ? metadata.grandparentRatingKey
            : metadata.ratingKey;

        if (metadataKey) {
            try {
                const result = await Native.fetchItemMetadata(serverUrl, plexToken, String(metadataKey));
                if (result.ok && result.value) {
                    fetchedMetadata = result.value;
                }
            } catch (error) {
                logger.warn("Failed to fetch item metadata:", error);
            }
        }
    }

    let name = "Plex";
    let details = "";
    let state = "";

    // Handle Timestamps / Progress Mode
    let timestamps: Activity["timestamps"];

    // Only show timestamps if not paused (unless mode is 'elapsed' which could theoretically show paused time, but standard behavior is hide on pause)
    // Actually, "elapsed" mode usually means showing *how long* you've been watching, which works even if paused?
    // But Discord mandates: timestamps -> "Time Left" (if end set) or "Elapsed" (if start set).
    // If paused, we usually clear timestamps to stop the timer.

    if (!isPaused && duration > 0 && progressMode !== "off") {
        const now = Date.now();
        if (progressMode === "bar") {
            timestamps = {
                start: now - viewOffset,
                end: now - viewOffset + duration,
            };
        } else if (progressMode === "elapsed") {
            timestamps = {
                start: now - viewOffset,
            };
        }
    }

    if (mediaType === "movie") {
        const title = metadata.title || "Unknown Movie";
        // Format: Title (Year)
        const year = (showYear && metadata.year) ? ` (${metadata.year})` : "";
        details = `${title}${year}`;

        // Format: Runtime · Genres
        const parts: string[] = [];
        if (showDuration && duration > 0) parts.push(formatRuntime(duration));
        if (showGenres && metadata.Genre) {
            parts.push(metadata.Genre.slice(0, 3).map(g => g.tag).join(", "));
        }

        state = parts.join(" · ");

        // If empty or just disabled, fallback
        if (!state) state = isPaused ? "Paused" : "Playing"; // Minimal fallback

    } else if (mediaType === "episode") {
        const seriesName = metadata.grandparentTitle || "Unknown Series";

        // Use pre-fetched series metadata for the year
        const seriesYear: number | undefined = fetchedMetadata?.year || metadata.grandparentYear;
        const yearStr = (showYear && seriesYear) ? ` (${seriesYear})` : "";

        const episodeTitle = metadata.title || "";
        const season = metadata.parentIndex ? `S${metadata.parentIndex.toString().padStart(2, "0")}` : "";
        const episode = metadata.index ? `E${metadata.index.toString().padStart(2, "0")}` : "";
        const episodeCode = season && episode ? `${season}${episode}` : "";

        // Format: Series Name (Year)
        details = `${seriesName}${yearStr}`;

        // Format: SxxExx • Episode Title
        state = episodeCode ? `${episodeCode} • ${episodeTitle}` : episodeTitle;

    } else if (mediaType === "track") {
        const trackTitle = metadata.title || "Unknown Track";
        const artist = metadata.grandparentTitle || "Unknown Artist";
        const album = metadata.parentTitle || "";

        name = artist;
        details = trackTitle;
        state = album || "";
    } else {
        return null;
    }

    // Handle paused state text (append to state)
    if (isPaused) {
        const pausedParts = [state]; // Start with existing state

        pausedParts.push("Paused");

        state = pausedParts.join(" · ");
    }

    // Build assets
    const assets: ActivityAssets = {};

    if (showPosters) {
        try {
            let thumbPath: string | undefined;

            if (mediaType === "episode") {
                thumbPath = metadata.grandparentThumb || metadata.parentThumb || metadata.thumb;
            } else {
                thumbPath = metadata.thumb || metadata.parentThumb || metadata.grandparentThumb;
            }

            // Use grandparentRatingKey for series (all episodes share the same poster)
            // Use ratingKey for movies and tracks
            const cacheKey = mediaType === "episode"
                ? (metadata.grandparentRatingKey || metadata.ratingKey)
                : metadata.ratingKey;

            if (thumbPath && cacheKey) {
                const result = await Native.getPosterUrl(
                    serverUrl,
                    plexToken,
                    thumbPath,
                    cacheKey,
                    imgurClientId
                );

                if (result.ok) {
                    assets.large_image = await getApplicationAsset(result.value);
                } else {
                    logger.warn("Failed to upload poster:", result.error);
                }
            } else {
                logger.warn(`No thumbPath (${thumbPath}) or cacheKey (${cacheKey}) found for ${metadata.title}`);
            }
        } catch (error) {
            logger.warn("Poster load failed", error);
        }
    }

    // Large text (tooltip)
    if (assets.large_image) {
        assets.large_text = mediaType === "track" ? "" : details;
    }



    // Build buttons (IMDb/TMDB)
    const buttons: string[] = [];
    const buttonUrls: string[] = [];

    if (buttonsEnabled && (mediaType === "movie" || mediaType === "episode") && fetchedMetadata) {
        // Use pre-fetched metadata for buttons (avoids duplicate API call)
        const { imdbId, tmdbId } = extractGuids(fetchedMetadata);

        if (imdbId) {
            buttons.push("IMDb");
            buttonUrls.push(`https://www.imdb.com/title/${imdbId}/`);
        }

        if (tmdbId) {
            buttons.push("TMDB");
            // For episodes, link to TV show; for movies, link to movie
            const tmdbType = mediaType === "episode" ? "tv" : "movie";
            buttonUrls.push(`https://www.themoviedb.org/${tmdbType}/${tmdbId}`);
        }
    }

    // Build timestamps (already calculated above)

    // Construct activity
    const activity: Activity = {
        application_id: appID || DEFAULT_APP_ID,
        name,
        details,
        state,
        type: activityType,
        assets,
        timestamps,
        buttons: buttons.length > 0 ? buttons : undefined,
        metadata: buttonUrls.length > 0 ? { button_urls: buttonUrls } : undefined,
        flags: ActivityFlags.INSTANCE,
    };

    return activity;
}

// Retry state
let retryCount = 0;
const MAX_RETRIES = 3;
const RETRY_DELAYS = [15000, 30000, 60000]; // 15s, 30s, 60s

// Main update function
async function updatePresence() {
    // Debug log to confirm loop is running
    // logger.info("updatePresence tick"); 

    if (!settings.store.enabled) {
        setActivity(null);
        return;
    }

    // Validate required settings (appID check optional since we have default but warned)
    if (!settings.store.serverUrl || !settings.store.plexToken || !settings.store.username) {
        logger.warn("Missing required settings (serverUrl, plexToken, or username)");
        return;
    }

    if (!settings.store.appID) {
        logger.warn("Missing Discord App ID in settings");
        // We continue in case user wants to test connection, but RPC might fail or use default
    }

    try {
        const result = await Native.fetchPlexSession(
            settings.store.serverUrl,
            settings.store.plexToken,
            settings.store.username
        );

        if (!result.ok) {
            logger.error("Native.fetchPlexSession failed:", result.error);
            throw new Error(result.error);
        }

        const session = result.value;

        if (!session) {
            logger.info("No active session found for user:", settings.store.username);
            // No active session - clear presence
            setActivity(null);
            retryCount = 0;
            return;
        }

        logger.info("Found active session:", JSON.stringify((session as any).title));

        // Build and set activity
        const activity = await buildActivity(session);
        logger.info("Setting activity:", JSON.stringify(activity));
        setActivity(activity);
        retryCount = 0; // Reset retry count on success
    } catch (error: any) {
        logger.error("Failed to update presence", error);

        // Retry with exponential backoff
        if (retryCount < MAX_RETRIES) {
            const delay = RETRY_DELAYS[retryCount];
            retryCount++;
            logger.info(`Retrying in ${delay / 1000}s (attempt ${retryCount}/${MAX_RETRIES})`);
            setTimeout(updatePresence, delay);
        } else {
            // Clear presence after max retries
            logger.error("Max retries reached, clearing presence");
            setActivity(null);
            retryCount = 0;
        }
    }
}

// Plugin definition
export default definePlugin({
    name: "PlexRPC",
    description: "Display your Plex status on Discord using Rich Presence",
    authors: [{ name: "nichtlegacy", id: 0n }],
    settings,

    // Discord hides buttons on your own Rich Presence for some reason. This patch disables that behaviour
    patches: [
        {
            find: ".buttons.length)>=1",
            replacement: {
                match: /.getId\(\)===\i.id/,
                replace: "$& && false"
            }
        }
    ],

    start() {
        logger.info("Starting Plex RPC");
        this.updatePresence();
        this.updateInterval = setInterval(() => {
            this.updatePresence();
        }, 15000); // 15 seconds
    },

    stop() {
        logger.info("Stopping Plex RPC");
        clearInterval(this.updateInterval);
        setActivity(null);
        retryCount = 0;
    },

    updatePresence,
});
