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

import "./settings.css";

import { classNameFactory } from "@api/Styles";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { classes } from "@utils/misc";
import { PluginNative } from "@utils/types";
import { Button, FluxDispatcher, Forms, React, Select, Text, TextInput } from "@webpack/common";

import { settings } from ".";

const cl = classNameFactory("vc-plexRPC-");
const Native = (VencordNative.pluginHelpers as any).PlexRPC as PluginNative<typeof import("./native")>;

// ============================================================================
// Reusable Setting Components
// ============================================================================

interface SettingSectionProps {
    title: string;
    icon: string;
    children: React.ReactNode;
}

function SettingSection({ title, icon, children }: SettingSectionProps) {
    return (
        <div className={cl("section")}>
            <div className={cl("section-header")}>
                <span className={cl("section-icon")}>{icon}</span>
                <Heading tag="h3" className={cl("section-title")}>{title}</Heading>
            </div>
            {children}
        </div>
    );
}

interface SubsectionProps {
    title: string;
    children: React.ReactNode;
}

function Subsection({ title, children }: SubsectionProps) {
    return (
        <div className={cl("subsection")}>
            <Heading tag="h5">{title}</Heading>
            {children}
        </div>
    );
}

interface SettingRowProps {
    children: React.ReactNode;
    fullWidth?: boolean;
}

function SettingRow({ children, fullWidth }: SettingRowProps) {
    return (
        <div className={classes(cl("row"), fullWidth && cl("row-full"))}>
            {children}
        </div>
    );
}

// SettingToggle removed - using FormSwitch from @components/FormSwitch instead

interface SettingSelectProps<T> {
    label: string;
    description?: string;
    value: T;
    options: { label: string; value: T; }[];
    onChange: (value: T) => void;
    disabled?: boolean;
}

function SettingSelect<T>({ label, description, value, options, onChange, disabled }: SettingSelectProps<T>) {
    return (
        <div className={classes(cl("setting"), disabled && cl("setting-disabled"))}>
            <Heading tag="h5">{label}</Heading>
            {description && <Text variant="text-sm/normal">{description}</Text>}
            <Select
                options={options}
                select={onChange}
                isSelected={v => v === value}
                serialize={v => String(v)}
                isDisabled={disabled}
            />
        </div>
    );
}

interface SettingInputProps {
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
    type?: "text" | "password";
}

function SettingInput({ label, description, value, onChange, placeholder, disabled, type = "text" }: SettingInputProps) {
    const [showPassword, setShowPassword] = React.useState(false);

    return (
        <div className={classes(cl("setting"), disabled && cl("setting-disabled"))}>
            <Heading tag="h5">{label}</Heading>
            {description && <Text variant="text-sm/normal">{description}</Text>}
            {type === "password" ? (
                <div className={cl("password-wrapper")}>
                    <TextInput
                        type={showPassword ? "text" : "password"}
                        value={value}
                        onChange={onChange}
                        placeholder={placeholder}
                        disabled={disabled}
                    />
                    <button
                        className={cl("password-toggle")}
                        onClick={() => setShowPassword(!showPassword)}
                        type="button"
                    >
                        {showPassword ? "🙈" : "👁️"}
                    </button>
                </div>
            ) : (
                <TextInput
                    type="text"
                    value={value}
                    onChange={onChange}
                    placeholder={placeholder}
                    disabled={disabled}
                />
            )}
        </div>
    );
}

interface CollapsibleProps {
    title: string;
    children: React.ReactNode;
    defaultExpanded?: boolean;
}

function Collapsible({ title, children, defaultExpanded = false }: CollapsibleProps) {
    const [expanded, setExpanded] = React.useState(defaultExpanded);

    return (
        <div className={cl("collapsible")}>
            <div
                className={cl("collapsible-header")}
                onClick={() => setExpanded(!expanded)}
            >
                <span className={classes(cl("collapsible-arrow"), expanded && "expanded")}>▸</span>
                <Text variant="text-md/medium">{title}</Text>
            </div>
            {expanded && (
                <div className={cl("collapsible-content")}>
                    {children}
                </div>
            )}
        </div>
    );
}

// ============================================================================
// Connection Settings - OAuth Section
// ============================================================================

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
    }

    async function handleSignIn() {
        setAuthState("authorizing");
        setErrorMessage("");

        try {
            // Step 1: Create PIN
            const pinResult = await Native.initiatePlexAuth();
            if (!pinResult.ok) {
                throw new Error(pinResult.error);
            }

            const { id, code, authUrl } = pinResult.value;

            // Step 2: Open browser
            window.open(authUrl, "_blank");

            // Step 3: Poll for authorization (max 5 minutes)
            const MAX_POLLS = 150;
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
            }

            if (!token) {
                throw new Error("Authorization timed out. Please try again.");
            }

            // Step 4: Fetch user info
            const userResult = await Native.fetchPlexUserInfo(token);
            if (!userResult.ok) {
                throw new Error(userResult.error);
            }

            // Step 5: Discover servers
            const serversResult = await Native.discoverPlexServers(token);
            if (!serversResult.ok) {
                throw new Error(serversResult.error);
            }

            // Parse XML
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(serversResult.value, "text/xml");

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

            // Step 6: Save token and username
            settings.store.plexToken = token;
            settings.store.username = userResult.value.username;

            if (servers.length > 1) {
                setDiscoveredServers(servers);
            } else if (servers.length === 1) {
                settings.store.serverUrl = servers[0].url;
                setAuthState("success");
            } else {
                throw new Error("No Plex servers found on your account.");
            }

        } catch (error: any) {
            setAuthState("error");
            setErrorMessage(error.message || "Authentication failed");
        }
    }

    function handleServerSelect() {
        const server = discoveredServers.find(s => s.name === selectedServer);
        if (server) {
            settings.store.serverUrl = server.url;
            setAuthState("success");
        }
    }

    return (
        <div className={cl("auth-card")}>
            {authState === "idle" && (
                <div className={cl("auth-status")}>
                    <Forms.FormText>
                        Sign in with your Plex account for automatic configuration.
                    </Forms.FormText>
                    <Button onClick={handleSignIn} style={{ marginTop: "8px" }}>
                        🔑 Sign in with Plex
                    </Button>
                </div>
            )}

            {authState === "authorizing" && (
                <div className={cl("auth-status")}>
                    <span className={cl("auth-waiting")}>
                        ⏳ Waiting for authorization...
                    </span>
                    <Forms.FormText>
                        Please complete the sign-in in your browser.
                    </Forms.FormText>
                </div>
            )}

            {authState === "success" && (
                <div className={cl("auth-status")}>
                    <span className={cl("auth-success")}>
                        ✅ Signed in as <strong>{settings.store.username}</strong>
                    </span>
                    <Text variant="text-sm/normal">
                        Server: {settings.store.serverUrl}
                    </Text>
                    <Button
                        onClick={handleSignOut}
                        color={Button.Colors.RED}
                        style={{ marginTop: "8px" }}
                    >
                        Sign Out
                    </Button>
                </div>
            )}

            {authState === "error" && (
                <div className={cl("auth-status")}>
                    <span className={cl("auth-error")}>
                        ❌ {errorMessage}
                    </span>
                    <Button onClick={handleSignIn} style={{ marginTop: "8px" }}>
                        Try Again
                    </Button>
                </div>
            )}

            {discoveredServers.length > 0 && (
                <div className={cl("server-select")}>
                    <Forms.FormText style={{ marginBottom: "8px" }}>
                        Multiple servers found. Please select one:
                    </Forms.FormText>
                    <Select
                        options={discoveredServers.map(s => ({
                            label: `${s.name} ${s.owned ? "(Owned)" : "(Shared)"}`,
                            value: s.name
                        }))}
                        select={v => setSelectedServer(v)}
                        isSelected={v => v === selectedServer}
                        serialize={v => v}
                        placeholder="Select a server..."
                    />
                    <Button
                        onClick={handleServerSelect}
                        disabled={!selectedServer}
                        style={{ marginTop: "8px" }}
                    >
                        Continue
                    </Button>
                </div>
            )}
        </div>
    );
}

// ============================================================================
// Connection Settings - Manual Entry Section
// ============================================================================

function ManualCredentialsSection() {
    const s = settings.use();
    const [testStatus, setTestStatus] = React.useState<"idle" | "testing" | "success" | "error">("idle");
    const [testError, setTestError] = React.useState("");

    async function handleTestConnection() {
        if (!s.serverUrl || !s.plexToken || !s.username) {
            setTestStatus("error");
            setTestError("Please fill in all fields.");
            return;
        }

        setTestStatus("testing");
        setTestError("");

        try {
            const result = await Native.fetchPlexSession(s.serverUrl, s.plexToken, s.username);
            if (result.ok) {
                setTestStatus("success");
            } else {
                throw new Error(result.error);
            }
        } catch (error: any) {
            setTestStatus("error");
            setTestError(error.message || "Connection failed");
        }
    }

    return (
        <>
            <SettingRow>
                <SettingInput
                    label="Server URL"
                    value={s.serverUrl ?? ""}
                    onChange={v => settings.store.serverUrl = v}
                    placeholder="192.168.1.100:32400 or https://xxx.plex.direct:32400"
                />
                <SettingInput
                    label="Username"
                    value={s.username ?? ""}
                    onChange={v => settings.store.username = v}
                    placeholder="Your Plex username (case-sensitive)"
                />
            </SettingRow>

            <SettingRow fullWidth>
                <SettingInput
                    label="Plex Token"
                    type="password"
                    value={s.plexToken ?? ""}
                    onChange={v => settings.store.plexToken = v}
                    placeholder="Your Plex authentication token"
                />
            </SettingRow>

            <div className={cl("button-row")}>
                <Button onClick={handleTestConnection} disabled={testStatus === "testing"}>
                    {testStatus === "testing" ? "Testing..." : "Test Connection"}
                </Button>
                {testStatus === "success" && (
                    <span className={cl("auth-success")}>✅ Connection successful!</span>
                )}
                {testStatus === "error" && (
                    <span className={cl("error")}>{testError}</span>
                )}
            </div>

            <div className={cl("helper-text")}>
                <a
                    href="https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/"
                    target="_blank"
                    rel="noreferrer"
                    className={cl("helper-link")}
                >
                    ℹ️ How to find your Plex token
                </a>
            </div>
        </>
    );
}

// ============================================================================
// Main Settings Component
// ============================================================================

export function PlexSettings() {
    const s = settings.use();

    return (
        <div className={cl("root")}>
            {/* Connection Settings */}
            <SettingSection title="Connection Settings" icon="🔗">
                <Subsection title="Discord Application">
                    <SettingRow fullWidth>
                        <SettingInput
                            label="Application ID"
                            description="Required - Create at Discord Developer Portal"
                            value={s.appID ?? ""}
                            onChange={v => settings.store.appID = v}
                            placeholder="Your Discord Application ID"
                        />
                    </SettingRow>
                    <div className={cl("helper-text")}>
                        <a
                            href="https://discord.com/developers/applications"
                            target="_blank"
                            rel="noreferrer"
                            className={cl("helper-link")}
                        >
                            ℹ️ Open Discord Developer Portal
                        </a>
                    </div>
                </Subsection>

                <Subsection title="Plex Authentication">
                    <PlexAuthSection />

                    <Collapsible title="Or enter credentials manually">
                        <ManualCredentialsSection />
                    </Collapsible>
                </Subsection>
            </SettingSection>

            {/* Display Settings */}
            <SettingSection title="Display Settings" icon="🎬">
                <FormSwitch
                    title="Show Release Year"
                    description="Display year in title (e.g. Movie (2024))"
                    value={s.showYear ?? true}
                    onChange={v => settings.store.showYear = v}
                />
                <FormSwitch
                    title="Show Genres"
                    description="Display genres for movies"
                    value={s.showGenres ?? true}
                    onChange={v => settings.store.showGenres = v}
                />
                <FormSwitch
                    title="Show Duration"
                    description="Display runtime (e.g. 2 hr 10 min)"
                    value={s.showDuration ?? true}
                    onChange={v => settings.store.showDuration = v}
                />

                <SettingSelect
                    label="Progress Mode"
                    description="How to display playback progress"
                    value={s.progressMode ?? "bar"}
                    options={[
                        { label: "Progress Bar", value: "bar" },
                        { label: "Elapsed Time", value: "elapsed" },
                        { label: "Hidden", value: "off" },
                    ]}
                    onChange={v => settings.store.progressMode = v}
                />
            </SettingSection>

            {/* Posters & Buttons Settings */}
            <SettingSection title="Posters & Buttons" icon="🖼️">
                <FormSwitch
                    title="Display Posters"
                    description="Show media artwork in presence"
                    value={s.showPosters ?? true}
                    onChange={v => settings.store.showPosters = v}
                />
                <FormSwitch
                    title="Show IMDb/TMDB Buttons"
                    description="Add links to movie databases"
                    value={s.buttonsEnabled ?? true}
                    onChange={v => settings.store.buttonsEnabled = v}
                />

                <SettingRow>
                    <SettingSelect
                        label="Enabled Media Types"
                        description="Which media types to show presence for"
                        value={s.enabledMediaTypes ?? "all"}
                        options={[
                            { label: "All media types", value: "all" },
                            { label: "Movies and TV only", value: "video" },
                            { label: "Music only", value: "music" },
                        ]}
                        onChange={v => settings.store.enabledMediaTypes = v}
                    />
                    <SettingInput
                        label="Imgur Client ID"
                        description="Optional fallback for poster upload"
                        value={s.imgurClientId ?? ""}
                        onChange={v => settings.store.imgurClientId = v}
                        placeholder="e.g. 12345abcdef"
                    />
                </SettingRow>
            </SettingSection>

            {/* Info Card */}
            <div className={cl("info-card")}>
                <Heading tag="h5">🔒 Privacy Notice</Heading>
                <Text variant="text-sm/normal">
                    Your Plex token is stored <strong>locally on your device</strong> and is never sent to Discord or any third party.
                    Only your Plex server and Litterbox (for temporary image hosting) receive data.
                </Text>
            </div>
        </div>
    );
}
