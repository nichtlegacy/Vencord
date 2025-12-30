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

import type { IpcMainInvokeEvent } from "electron";
import { IpcRes } from "@utils/types";

// Native module for Plex RPC - handles CORS bypass and image uploads

interface ImageCacheEntry {
    litterboxUrl: string;
    uploadedAt: number;
    plexThumbUrl: string;
}

interface PlexSession {
    User?: { title?: string; };
    Player?: { state?: string; };
    Metadata?: any;
    viewOffset?: number;
    duration?: number;
    Genre?: Array<{ tag: string; }>;
}

const imageCache = new Map<string, ImageCacheEntry>();

/**
 * Normalizes Plex server URL to include protocol
 * Accepts: "192.168.1.100:32400", "http://...", "https://..."
 */
function normalizeServerUrl(input: string): string {
    if (!input) return "";

    const trimmed = input.trim();
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        return trimmed;
    }

    // Default to http:// for local IPs
    return `http://${trimmed}`;
}

/**
 * Fetches current Plex session for the specified username
 */
export async function fetchPlexSession(
    _event: IpcMainInvokeEvent,
    serverUrl: string,
    plexToken: string,
    username: string
): Promise<IpcRes<PlexSession | null>> {
    try {
        const normalizedUrl = normalizeServerUrl(serverUrl);
        const url = `${normalizedUrl}/status/sessions`;
        const params = new URLSearchParams({ "X-Plex-Token": plexToken });

        console.log(`[PlexRPC-Native] Fetching: ${url}`);

        const response = await fetch(`${url}?${params}`, {
            headers: { "Accept": "application/json" },
        });

        if (!response.ok) {
            console.error(`[PlexRPC-Native] API Error: ${response.status} ${response.statusText}`);
            return { ok: false, error: `Plex API error: ${response.status} ${response.statusText}` };
        }

        const data = await response.json();
        const sessions: PlexSession[] = data.MediaContainer?.Metadata || [];

        console.log(`[PlexRPC-Native] Found ${sessions.length} sessions total.`);
        if (sessions.length > 0) {
            console.log(`[PlexRPC-Native] Session Users: ${sessions.map(s => s.User?.title).join(", ")}`);
        }

        // Filter by username (exact match, case-sensitive)
        const userSessions = sessions.filter(s => s.User?.title === username);

        if (userSessions.length === 0) {
            console.log(`[PlexRPC-Native] No matches for username: ${username}`);
            return { ok: true, value: null };
        }

        // Prioritize playing sessions over paused
        const playingSession = userSessions.find(s => s.Player?.state === "playing");
        const selectedSession = playingSession || userSessions[0];

        return { ok: true, value: selectedSession };
    } catch (error: any) {
        console.error(`[PlexRPC-Native] Network Logic Error:`, error);
        return { ok: false, error: error.message || "Network error" };
    }
}

/**
 * Fetches full item metadata (including GUID array) for a specific ratingKey
 */
export async function fetchItemMetadata(
    _event: IpcMainInvokeEvent,
    serverUrl: string,
    plexToken: string,
    ratingKey: string
): Promise<IpcRes<any>> {
    try {
        const normalizedUrl = normalizeServerUrl(serverUrl);
        const url = `${normalizedUrl}/library/metadata/${ratingKey}`;
        const params = new URLSearchParams({ "X-Plex-Token": plexToken });

        console.log(`[PlexRPC-Native] Fetching metadata for ratingKey: ${ratingKey}`);

        const response = await fetch(`${url}?${params}`, {
            headers: { "Accept": "application/json" },
        });

        if (!response.ok) {
            console.error(`[PlexRPC-Native] Metadata API Error: ${response.status}`);
            return { ok: false, error: `Metadata API error: ${response.status}` };
        }

        const data = await response.json();
        const item = data.MediaContainer?.Metadata?.[0];

        if (!item) {
            return { ok: false, error: "No metadata found" };
        }

        return { ok: true, value: item };
    } catch (error: any) {
        console.error(`[PlexRPC-Native] Metadata fetch error:`, error);
        return { ok: false, error: error.message || "Network error" };
    }
}

/**
 * Validates Plex connection and token
 */
export async function validatePlexConnection(
    _event: IpcMainInvokeEvent,
    serverUrl: string,
    plexToken: string
): Promise<IpcRes<{ valid: boolean; error?: string; }>> {
    try {
        const normalizedUrl = normalizeServerUrl(serverUrl);

        // Test basic connectivity via sessions endpoint
        const sessionsUrl = `${normalizedUrl}/status/sessions`;
        const sessionsParams = new URLSearchParams({ "X-Plex-Token": plexToken });

        const sessionsResponse = await fetch(`${sessionsUrl}?${sessionsParams}`, {
            headers: { "Accept": "application/json" },
        });

        if (!sessionsResponse.ok) {
            return {
                ok: true,
                value: {
                    valid: false,
                    error: `Server unreachable: HTTP ${sessionsResponse.status}`,
                },
            };
        }

        // Validate token via identity endpoint
        const identityUrl = `${normalizedUrl}/identity`;
        const identityParams = new URLSearchParams({ "X-Plex-Token": plexToken });

        const identityResponse = await fetch(`${identityUrl}?${identityParams}`, {
            headers: { "Accept": "application/json" },
        });

        if (!identityResponse.ok) {
            return {
                ok: true,
                value: {
                    valid: false,
                    error: "Invalid Plex token",
                },
            };
        }

        return { ok: true, value: { valid: true } };
    } catch (error: any) {
        return {
            ok: true,
            value: {
                valid: false,
                error: `Network error: ${error.message}`,
            },
        };
    }
}

/**
 * Checks if a URL is accessible (for cache validation)
 */
async function checkUrlValid(url: string): Promise<boolean> {
    try {
        const response = await fetch(url, { method: "HEAD" });
        return response.ok;
    } catch {
        return false;
    }
}

/**
 * Uploads an image to Litterbox (72h retention)
 */
async function uploadToLitterbox(imageBlob: Buffer): Promise<string> {
    const formData = new FormData();

    formData.append("reqtype", "fileupload");
    formData.append("time", "72h");
    // Convert Buffer to Uint8Array for Blob compatibility
    const blob = new Blob([new Uint8Array(imageBlob)], { type: "image/png" });
    formData.append("fileToUpload", blob, "poster.png");

    const response = await fetch("https://litterbox.catbox.moe/resources/internals/api.php", {
        method: "POST",
        body: formData,
    });

    if (!response.ok) {
        throw new Error(`Litterbox upload failed: ${response.status}`);
    }

    const text = await response.text();
    return text.trim();
}

/**
 * Fetches poster from Plex and uploads to Litterbox with caching
 */
export async function getPosterUrl(
    _event: IpcMainInvokeEvent,
    serverUrl: string,
    plexToken: string,
    thumbPath: string,
    ratingKey: string
): Promise<IpcRes<string>> {
    try {
        // Check cache first
        const cached = imageCache.get(ratingKey);

        if (cached) {
            // Validate cached URL is still accessible
            const isValid = await checkUrlValid(cached.litterboxUrl);
            if (isValid) {
                return { ok: true, value: cached.litterboxUrl };
            } else {
                // Remove invalid cache entry
                imageCache.delete(ratingKey);
            }
        }

        // Download from Plex
        const normalizedUrl = normalizeServerUrl(serverUrl);
        const plexImageUrl = `${normalizedUrl}${thumbPath}`;
        const params = new URLSearchParams({ "X-Plex-Token": plexToken });

        const imageResponse = await fetch(`${plexImageUrl}?${params}`);

        if (!imageResponse.ok) {
            return { ok: false, error: `Failed to fetch poster: ${imageResponse.status}` };
        }

        let imageBuffer = Buffer.from(await imageResponse.arrayBuffer());

        // Add transparent padding to make image square (like Python version's PIL.ImageOps.pad)
        // Discord Rich Presence always displays large_image as 1:1
        const { nativeImage } = require("electron");
        const originalImage = nativeImage.createFromBuffer(imageBuffer);
        const { width, height } = originalImage.getSize();

        // Only add padding if image is not already square
        if (width !== height) {
            try {
                const size = Math.max(width, height);
                const xOffset = Math.floor((size - width) / 2);
                const yOffset = Math.floor((size - height) / 2);

                console.log(`[PlexRPC-Native] Adding padding: ${width}x${height} → ${size}x${size}`);

                // Create transparent square using bitmap manipulation (inspired by petpet plugin)
                const bytesPerPixel = 4; // RGBA
                const squareBuffer = Buffer.alloc(size * size * bytesPerPixel);
                squareBuffer.fill(0); // Fill with transparent pixels (0,0,0,0)

                // Get original image bitmap data
                const originalBitmap = originalImage.toBitmap();

                // Copy original image pixels to center of square buffer
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const srcIdx = (y * width + x) * bytesPerPixel;
                        const destIdx = ((y + yOffset) * size + (x + xOffset)) * bytesPerPixel;

                        // Copy RGBA values
                        squareBuffer[destIdx] = originalBitmap[srcIdx];         // R
                        squareBuffer[destIdx + 1] = originalBitmap[srcIdx + 1]; // G
                        squareBuffer[destIdx + 2] = originalBitmap[srcIdx + 2]; // B
                        squareBuffer[destIdx + 3] = originalBitmap[srcIdx + 3]; // A
                    }
                }

                // Create padded image from bitmap
                const paddedImage = nativeImage.createFromBitmap(squareBuffer, { width: size, height: size });
                imageBuffer = paddedImage.toPNG();

                console.log("[PlexRPC-Native] Padding added successfully");
            } catch (error) {
                console.error("[PlexRPC-Native] Failed to add padding, using original:", error);
                // Fall back to original image
            }
        }

        // Upload to Litterbox
        const litterboxUrl = await uploadToLitterbox(imageBuffer);

        // Cache the result
        imageCache.set(ratingKey, {
            litterboxUrl,
            uploadedAt: Date.now(),
            plexThumbUrl: thumbPath,
        });

        return { ok: true, value: litterboxUrl };
    } catch (error: any) {
        return { ok: false, error: error.message || "Image upload failed" };
    }
}

/**
 * Clears the image cache (useful for testing/debugging)
 */
export function clearImageCache(_event: IpcMainInvokeEvent): void {
    imageCache.clear();
}

// ====================================================================
// OAuth Functions
// ====================================================================

/**
 * Initiate Plex OAuth flow - creates a PIN
 */
export async function initiatePlexAuth(
    _event: IpcMainInvokeEvent
): Promise<IpcRes<{ id: string; code: string; authUrl: string; }>> {
    try {
        const response = await fetch("https://plex.tv/api/v2/pins.json?strong=true", {
            method: "POST",
            headers: {
                "X-Plex-Product": "PlexRPC",
                "X-Plex-Client-Identifier": "plexrpc-vencord",
            },
        });

        if (!response.ok) {
            return { ok: false, error: `Pin creation failed: ${response.status}` };
        }

        const data = await response.json();
        const authUrl = `https://app.plex.tv/auth#?clientID=plexrpc-vencord&code=${data.code}&context[device][product]=PlexRPC`;

        return {
            ok: true,
            value: {
                id: data.id,
                code: data.code,
                authUrl,
            },
        };
    } catch (error: any) {
        return { ok: false, error: error.message || "Auth initiation failed" };
    }
}

/**
 * Check if PIN has been authorized (polling function)
 */
export async function checkPlexAuthStatus(
    _event: IpcMainInvokeEvent,
    pinId: string,
    code: string
): Promise<IpcRes<string | null>> {
    try {
        const response = await fetch(`https://plex.tv/api/v2/pins/${pinId}.json?code=${code}`, {
            headers: {
                "X-Plex-Client-Identifier": "plexrpc-vencord",
            },
        });

        if (!response.ok) {
            return { ok: false, error: `Status check failed: ${response.status}` };
        }

        const data = await response.json();

        // authToken is null until user authorizes
        return { ok: true, value: data.authToken || null };
    } catch (error: any) {
        return { ok: false, error: error.message || "Status check failed" };
    }
}

/**
 * Fetch user info with token
 */
export async function fetchPlexUserInfo(
    _event: IpcMainInvokeEvent,
    token: string
): Promise<IpcRes<{ username: string; email: string; }>> {
    try {
        const response = await fetch("https://plex.tv/api/v2/user", {
            headers: {
                "Accept": "application/json",
                "X-Plex-Token": token,
            },
        });

        if (!response.ok) {
            return { ok: false, error: `User info fetch failed: ${response.status}` };
        }

        const data = await response.json();

        return {
            ok: true,
            value: {
                username: data.username,
                email: data.email,
            },
        };
    } catch (error: any) {
        return { ok: false, error: error.message || "User info fetch failed" };
    }
}

/**
 * Discover available Plex servers
 */
export async function discoverPlexServers(
    _event: IpcMainInvokeEvent,
    token: string
): Promise<IpcRes<string>> {
    try {
        const response = await fetch("https://plex.tv/api/resources?includeHttps=1&includeRelay=1", {
            headers: {
                "X-Plex-Client-Identifier": "plexrpc-vencord",
                "X-Plex-Token": token,
            },
        });

        if (!response.ok) {
            return { ok: false, error: `Server discovery failed: ${response.status}` };
        }

        // Return raw XML - parsing happens in renderer where DOMParser exists
        const xmlText = await response.text();
        return { ok: true, value: xmlText };
    } catch (error: any) {
        return { ok: false, error: error.message || "Server discovery failed" };
    }
}

