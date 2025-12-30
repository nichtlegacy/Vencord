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
import { LinkButton } from "@components/Button";
import { Card } from "@components/Card";
import { Forms } from "@webpack/common";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Activity, ActivityAssets } from "@vencord/discord-types";
import { ActivityFlags, ActivityType } from "@vencord/discord-types/enums";

import { ApplicationAssetUtils, FluxDispatcher } from "@webpack/common";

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
    parentIndex?: number;
    index?: number;
    thumb?: string;
    ratingKey?: string;
    Guid?: Array<{ id?: string; }>;
    grandparentThumb?: string;
    parentThumb?: string;
}

// Settings
const settings = definePluginSettings({
    enabled: {
        description: "Enable Plex Rich Presence",
        type: OptionType.BOOLEAN,
        default: true,
    },
    appID: {
        description: "Discord Application ID (Required)",
        type: OptionType.STRING,
        placeholder: "Paste your Application ID here",
        restartNeeded: true,
    },
    serverUrl: {
        description: "Plex Server URL",
        type: OptionType.STRING,
        placeholder: "192.168.1.100:32400 or https://xxx.plex.direct:32400",
    },
    plexToken: {
        description: "Plex Authentication Token",
        type: OptionType.STRING,
        placeholder: "Your Plex token (e.g., from Plex Web → Settings → Network)",
    },
    username: {
        description: "Plex Username",
        type: OptionType.STRING,
        placeholder: "Your Plex username (case-sensitive)",
    },
    showYear: {
        description: "Show release year in details",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showPauseIcon: {
        description: "Show pause icon when media is paused",
        type: OptionType.BOOLEAN,
        default: true,
    },
    // ... (omitting lines between for brevity in tool call, ensuring context match)


    pauseIconMode: {
        description: "How to display pause status",
        type: OptionType.SELECT,
        options: [
            { label: "Small icon overlay", value: "icon" },
            { label: "In status text (⏸)", value: "text" },
            { label: "Both", value: "both", default: true },
        ],
    },
    buttonsEnabled: {
        description: "Show buttons for IMDb/TMDB",
        type: OptionType.BOOLEAN,
        default: true,
    },
    enabledMediaTypes: {
        description: "Show presence for these media types",
        type: OptionType.SELECT,
        options: [
            { label: "All media types", value: "all", default: true },
            { label: "Movies and TV only", value: "video" },
            { label: "Music only", value: "music" },
        ],
    },
});

// Helper: Get Discord application asset
async function getApplicationAsset(key: string): Promise<string> {
    const appId = settings.store.appID || DEFAULT_APP_ID;
    return (await ApplicationAssetUtils.fetchAssetIds(appId, [key]))[0];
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
    const guids = session.Guid || [];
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
    const { serverUrl, plexToken, showYear, showPauseIcon, pauseIconMode, enabledMediaTypes, buttonsEnabled, appID } = settings.store;
    if (!serverUrl || !plexToken) return null;

    // In Plex API JSON, the session object itself contains the metadata properties
    const metadata = session;
    if (!metadata || !metadata.type) return null;

    const mediaType = metadata.type;
    const playerState = session.Player?.state || "playing";
    const viewOffset = session.viewOffset || 0;
    const duration = session.duration || 0; // NEW: Duration for timeline

    // Check if media type is enabled
    if (enabledMediaTypes === "video" && mediaType === "track") return null;
    if (enabledMediaTypes === "music" && (mediaType === "movie" || mediaType === "episode")) return null;

    // Determine activity type
    const activityType = mediaType === "track" ? ActivityType.LISTENING : ActivityType.WATCHING;

    // Build title and details based on media type
    let name = "Plex";
    let details = "";
    let state = "";

    // Handle Timestamps (Progress Bar)
    // Only show if playing and duration is available
    let timestamps: Activity["timestamps"];
    const isPaused = playerState === "paused";
    if (!isPaused && duration > 0) {
        const now = Date.now();
        timestamps = {
            start: now - viewOffset,
            end: now - viewOffset + duration,
        };
    }

    if (mediaType === "movie") {
        const title = metadata.title || "Unknown Movie";
        // Format: Title (Year)
        const year = metadata.year ? ` (${metadata.year})` : "";
        details = `${title}${year}`;

        // Format: Runtime · Genres
        const runtimeStr = duration > 0 ? formatRuntime(duration) : "";
        const genres = metadata.Genre?.slice(0, 3).map(g => g.tag).join(", ") || "";

        state = [runtimeStr, genres].filter(Boolean).join(" · ");

        // If empty, fallback
        if (!state) state = isPaused ? "Paused" : "Playing";
    } else if (mediaType === "episode") {
        const seriesName = metadata.grandparentTitle || "Unknown Series";
        const year = metadata.grandparentYear || metadata.year;
        const yearStr = (showYear && year) ? ` (${year})` : "";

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
        state = album ? `${artist} · ${album}` : artist;
    } else {
        // Unsupported media type
        return null;
    }

    // Handle paused state - add elapsed time and "Paused" text (like GitHub repo)
    if (isPaused && mediaType !== "track") {
        // For movies and episodes: add elapsed time and "Paused" to state
        const elapsedStr = formatTime(viewOffset);
        state = `${state} · ${elapsedStr} elapsed · Paused`;
    } else if (isPaused && showPauseIcon) {
        // For music tracks: keep the old pause emoji behavior
        if (pauseIconMode === "text" || pauseIconMode === "both") {
            state = `⏸ ${state}`;
        }
    }

    // Build assets (poster image)
    let posterUrl: string | undefined;
    try {
        let thumbPath: string | undefined;

        // Image priority selection
        if (mediaType === "episode") {
            // For episodes: Series Poster > Season Poster > Episode Thumb
            thumbPath = metadata.grandparentThumb || metadata.parentThumb || metadata.thumb;
        } else {
            // For movies/others: Item Thumb > Parent > Grandparent
            thumbPath = metadata.thumb || metadata.parentThumb || metadata.grandparentThumb;
        }

        const ratingKey = metadata.ratingKey;

        if (thumbPath && ratingKey) {
            const result = await Native.getPosterUrl(
                serverUrl,
                plexToken,
                thumbPath,
                ratingKey
            );

            if (result.ok) {
                // Now that native.ts creates square images, we can safely use getApplicationAsset
                posterUrl = await getApplicationAsset(result.value);
            } else {
                logger.warn("Failed to get poster URL, using fallback", result.error);
            }
        }
    } catch (error) {
        logger.warn("Poster upload failed, using fallback", error);
    }

    const assets: ActivityAssets = {
        large_image: posterUrl,
        large_text: details,
    };

    // Small Image Logic (Pause Icon only)
    let smallImageKey: string | undefined;
    let smallImageText: string | undefined;

    if (isPaused && showPauseIcon && (pauseIconMode === "icon" || pauseIconMode === "both")) {
        // Overwrite with Pause Icon
        smallImageKey = "pause-icon";
        smallImageText = "Paused";
    }

    // Load the small asset
    if (smallImageKey) {
        try {
            // If it's the custom logo URL, we need to treat it as an external asset?
            // Actually, getApplicationAsset logic handles logic:
            // If key starts with http -> it's treated as external if filtered properly or we rely on the asset proxy.
            // Wait, getApplicationAsset wraps fetchAssetIds. 
            // If customPlexLogoUrl is a URL, fetchAssetIds handles it?
            // Yes, Vencord's fetchAssetIds usually handles proxying for external URLs if valid.
            assets.small_image = await getApplicationAsset(smallImageKey);
            assets.small_text = smallImageText;
        } catch (error) {
            logger.warn(`Failed to load small image: ${smallImageKey}`, error);
        }
    }

    // Build buttons (IMDb/TMDB)
    const buttons: string[] = [];
    const buttonUrls: string[] = [];

    if (buttonsEnabled && mediaType === "movie") {
        const { imdbId, tmdbId } = extractGuids(metadata);

        if (imdbId) {
            buttons.push("IMDb");
            buttonUrls.push(`https://www.imdb.com/title/${imdbId}/`);
        }

        if (tmdbId) {
            buttons.push("TMDB");
            buttonUrls.push(`https://www.themoviedb.org/movie/${tmdbId}`);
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
    authors: [{ name: "rbobb", id: 0n }],
    settings,

    settingsAboutComponent() {
        return (
            <>
                <Card>
                    <Forms.FormTitle>🔒 Security Notice</Forms.FormTitle>
                    <Forms.FormText>
                        Your Plex token grants full access to your Plex account.
                        It is stored <strong>locally on your device</strong> and <strong>never sent to Discord
                            or any third party</strong>. Only your local Plex server and
                        Litterbox (for image uploads) receive data.
                    </Forms.FormText>
                </Card>
                <Card style={{ marginTop: "10px" }}>
                    <Forms.FormTitle>📝 How to get your Plex Token</Forms.FormTitle>
                    <Forms.FormText>
                        1. Open Plex Web (app.plex.tv/web)<br />
                        2. Play any media<br />
                        3. Click the three dots → "Get Info"<br />
                        4. Click "View XML"<br />
                        5. In the URL, find <code>X-Plex-Token=...</code> and copy the token
                    </Forms.FormText>
                    <LinkButton href="https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/">
                        Official Guide
                    </LinkButton>
                </Card>
                <Card style={{ marginTop: "10px" }}>
                    <Forms.FormTitle>🎨 Discord Application Setup (Required)</Forms.FormTitle>
                    <Forms.FormText>
                        1. Go to <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a><br />
                        2. Create "New Application"<br />
                        3. Go to "Rich Presence" → "Art Assets"<br />
                        4. Upload asset (<code>pause-icon</code>)<br />
                        5. Copy <strong>Application ID</strong> and paste it into the plugin settings above.
                    </Forms.FormText>
                </Card>
            </>
        );
    },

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
    },

    updatePresence,
});
