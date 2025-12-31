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

import { ApplicationAssetUtils, Button, FluxDispatcher, React } from "@webpack/common";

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
    Guid?: Array<{ id?: string; }>;
    grandparentThumb?: string;
    parentThumb?: string;
}

// Settings
export const settings = definePluginSettings({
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
        placeholder: "Your Plex token",
    },
    username: {
        description: "Plex Username",
        type: OptionType.STRING,
        placeholder: "Your Plex username (case-sensitive)",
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
    showDuration: {
        description: "Show duration (e.g. '2 hr 10 min')",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showGenres: {
        description: "Show specific genres (e.g. 'Action, Adventure')",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showYear: {
        description: "Show release year",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showPosters: {
        description: "Show media posters",
        type: OptionType.BOOLEAN,
        default: true,
    },
    progressMode: {
        description: "Time display mode",
        type: OptionType.SELECT,
        options: [
            { label: "Progress Bar", value: "bar", default: true },
            { label: "Elapsed Time", value: "elapsed" },
            { label: "Hidden", value: "off" },
        ],
    },
    imgurClientId: {
        description: "Imgur Client ID (Optional, fallback for poster upload)",
        type: OptionType.STRING,
        placeholder: "e.g. 12345abcdef",
    },
});

// ====================================================================
// OAuth UI Component
// ====================================================================

function PlexAuthSection() {
    type AuthState = "idle" | "authorizing" | "success" | "error";

    const [authState, setAuthState] = React.useState<AuthState>("idle");
    const [errorMessage, setErrorMessage] = React.useState("");
    const [discoveredServers, setDiscoveredServers] = React.useState<Array<{ name: string; url: string; owned: boolean; }>>([]);
    const [selectedServer, setSelectedServer] = React.useState("");

    // Check if already authenticated on mount
    React.useEffect(() => {
        if (settings.store.plexToken && settings.store.username && settings.store.serverUrl) {
            setAuthState("success");
        }
    }, []);

    function handleSignOut() {
        settings.store.plexToken = "";
        settings.store.username = "";
        settings.store.serverUrl = "";
        setAuthState("idle");
        setErrorMessage("");
        setDiscoveredServers([]);

        // Clear Rich Presence
        FluxDispatcher.dispatch({
            type: "LOCAL_ACTIVITY_UPDATE",
            activity: null,
            socketId: "PlexRPC",
        });

        logger.info("Signed out from Plex");
    }

    async function handleSignIn() {
        setAuthState("authorizing");
        setErrorMessage("");

        try {
            // Step 1: Create PIN
            logger.info("Starting Plex OAuth flow");
            const pinResult = await Native.initiatePlexAuth();
            if (!pinResult.ok) {
                throw new Error(pinResult.error);
            }

            const { id, code, authUrl } = pinResult.value;
            logger.info("PIN created, opening browser");

            // Step 2: Open browser
            window.open(authUrl, "_blank");

            // Step 3: Poll for authorization (max 5 minutes)
            const MAX_POLLS = 150; // 5 min at 2s intervals
            let polls = 0;
            let token: string | null = null;

            while (polls < MAX_POLLS && !token) {
                await new Promise(resolve => setTimeout(resolve, 2000));

                const statusResult = await Native.checkPlexAuthStatus(id, code);
                if (!statusResult.ok) {
                    throw new Error(statusResult.error);
                }

                token = statusResult.value;
                polls++;

                if (token) {
                    logger.info("Authorization received!");
                }
            }

            if (!token) {
                throw new Error("Authorization timed out. Please try again.");
            }

            // Step 4: Fetch user info
            logger.info("Fetching user info");
            const userResult = await Native.fetchPlexUserInfo(token);
            if (!userResult.ok) {
                throw new Error(userResult.error);
            }

            logger.info(`Authenticated as: ${userResult.value.username}`);

            // Step 5: Discover servers
            logger.info("Discovering servers");
            const serversResult = await Native.discoverPlexServers(token);
            if (!serversResult.ok) {
                throw new Error(serversResult.error);
            }

            // Parse XML (DOMParser is available in renderer)
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(serversResult.value, "text/xml");

            // Extract servers from XML
            const devices = Array.from(xmlDoc.querySelectorAll("Device"));
            const servers = devices
                .filter(device => device.getAttribute("product") === "Plex Media Server")
                .map(device => {
                    const connection = device.querySelector("Connection");
                    return {
                        name: device.getAttribute("name") || "Unknown Server",
                        url: connection?.getAttribute("uri") || "",
                        owned: device.getAttribute("owned") === "1",
                    };
                })
                .filter(server => server.url);

            logger.info(`Found ${servers.length} server(s)`);

            // Step 6: Save token and username
            settings.store.plexToken = token;
            settings.store.username = userResult.value.username;

            // Show server selection if multiple servers
            if (servers.length > 1) {
                setDiscoveredServers(servers);
            } else if (servers.length === 1) {
                settings.store.serverUrl = servers[0].url;
                setAuthState("success");
                logger.info("Auto-selected single server");
            } else {
                throw new Error("No Plex servers found on your account.");
            }

        } catch (error: any) {
            logger.error("OAuth failed:", error);
            setAuthState("error");
            setErrorMessage(error.message || "Authentication failed");
        }
    }

    function handleServerSelect() {
        const server = discoveredServers.find(s => s.name === selectedServer);
        if (server) {
            settings.store.serverUrl = server.url;
            setAuthState("success");
            logger.info(`Selected server: ${server.name}`);
        }
    }

    return (
        <Card>
            <Forms.FormTitle>🔐 Plex Authentication</Forms.FormTitle>

            {authState === "idle" && (
                <>
                    <Forms.FormText>
                        Sign in with your Plex account to automatically configure the plugin.
                    </Forms.FormText>
                    <Button onClick={handleSignIn} style={{ marginTop: "8px" }}>
                        Sign in to Plex
                    </Button>
                </>
            )}

            {authState === "authorizing" && (
                <>
                    <Forms.FormText>
                        ⏳ Waiting for authorization...
                        <br />
                        Please complete the authorization in your browser.
                    </Forms.FormText>
                </>
            )}

            {authState === "success" && (
                <>
                    <Forms.FormText style={{ color: "var(--text-positive)" }}>
                        ✅ Successfully authenticated as <strong>{settings.store.username}</strong>!
                    </Forms.FormText>
                    <Button
                        onClick={handleSignOut}
                        color={Button.Colors.RED}
                        style={{ marginTop: "8px" }}
                    >
                        Sign Out
                    </Button>
                </>
            )}

            {authState === "error" && (
                <>
                    <Forms.FormText style={{ color: "var(--text-danger)" }}>
                        ❌ {errorMessage}
                    </Forms.FormText>
                    <Button onClick={handleSignIn} style={{ marginTop: "8px" }}>
                        Try Again
                    </Button>
                </>
            )}

            {discoveredServers.length > 0 && (
                <>
                    <Forms.FormTitle style={{ marginTop: "12px" }}>Select Server</Forms.FormTitle>
                    <Forms.FormText>
                        Multiple servers found. Please select one:
                    </Forms.FormText>
                    <select
                        value={selectedServer}
                        onChange={e => setSelectedServer(e.target.value)}
                        style={{ marginTop: "8px", width: "100%", padding: "8px" }}
                    >
                        <option value="">-- Select a server --</option>
                        {discoveredServers.map(server => (
                            <option key={server.name} value={server.name}>
                                {server.name} {server.owned ? "(Owned)" : "(Shared)"}
                            </option>
                        ))}
                    </select>
                    <Button
                        onClick={handleServerSelect}
                        disabled={!selectedServer}
                        style={{ marginTop: "8px" }}
                    >
                        Continue
                    </Button>
                </>
            )}

            <Forms.FormDivider style={{ marginTop: "16px", marginBottom: "16px" }} />

            <Forms.FormText style={{ fontSize: "12px", opacity: 0.8 }}>
                Or manually enter your credentials in the settings below.
            </Forms.FormText>
        </Card>
    );
}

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

            const ratingKey = metadata.ratingKey;

            if (thumbPath && ratingKey) {
                const result = await Native.getPosterUrl(
                    serverUrl,
                    plexToken,
                    thumbPath,
                    ratingKey,
                    imgurClientId
                );

                if (result.ok) {
                    assets.large_image = await getApplicationAsset(result.value);
                } else {
                    logger.warn("Failed to upload poster:", result.error);
                }
            } else {
                logger.warn(`No thumbPath (${thumbPath}) or ratingKey (${ratingKey}) found for ${metadata.title}`);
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

    settingsAboutComponent() {
        return (
            <>
                <PlexAuthSection />

                <Card style={{ marginTop: "10px" }}>
                    <Forms.FormTitle>� Manual Configuration (Optional)</Forms.FormTitle>
                    <Forms.FormText>
                        Your Plex token grants full access to your Plex account. It is stored <strong>locally on your device</strong> and <strong>never sent to Discord or any third party</strong>.
                    </Forms.FormText>
                    <Forms.FormText style={{ marginTop: "8px" }}>
                        Only your local Plex server and Litterbox (for temporary image hosting) receive data.
                    </Forms.FormText>
                </Card>

                <Card style={{ marginTop: "10px" }}>
                    <Forms.FormTitle>🎨 Discord Application Setup</Forms.FormTitle>
                    <Forms.FormText>
                        1. Go to <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a><br />
                        2. Create a new application<br />
                        3. Copy your <strong>Application ID</strong> and paste it in the settings above
                    </Forms.FormText>
                </Card>

                <Card style={{ marginTop: "10px" }}>
                    <Forms.FormTitle>📝 Finding Your Plex Token</Forms.FormTitle>
                    <Forms.FormText>
                        1. Open <a href="https://app.plex.tv/web" target="_blank" rel="noreferrer">Plex Web</a><br />
                        2. Play any media<br />
                        3. Click the three dots (···) → "Get Info"<br />
                        4. Click "View XML"<br />
                        5. In the URL, find <code>X-Plex-Token=...</code> and copy the token value
                    </Forms.FormText>
                    <LinkButton
                        href="https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/"
                        style={{ marginTop: "8px" }}
                    >
                        Official Plex Guide
                    </LinkButton>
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
