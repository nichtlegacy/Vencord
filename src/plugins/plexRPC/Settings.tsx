import { LinkButton } from "@components/Button";
import { Card } from "@components/Card";
import { Divider } from "@components/Divider";
import { Heading } from "@components/Heading";
import { Forms } from "@webpack/common";
import { Button, React, Switch, TextInput, Select } from "@webpack/common";
import { PluginNative } from "@utils/types";
import { settings } from "./index";
import { Logger } from "@utils/Logger";

const logger = new Logger("PlexRPC:Settings");
const Native = (VencordNative.pluginHelpers as any).PlexRPC as PluginNative<typeof import("./native")>;

export function PlexSettings() {
    // We need to use settings.use() hook if available, or forceUpdate
    // definePluginSettings usually provides .use() method on the store object if it's wrapping Zustand?
    // Wait, definePluginSettings returns an object where keys are settings.
    // Actually, looking at CustomRPC: settings.use() is used.
    // Let's verify what definePluginSettings returns in Vencord.
    // It returns an object that has a .use() method if imported correctly?
    // No, definePluginSettings returns the settings definition. 
    // The actual store is accessed via settings.store?
    // In CustomRPC: import CustomRPCPlugin, { setRpc, settings, TimestampMode } from ".";
    // And in index.tsx of CustomRPC: export const settings = definePluginSettings(...)

    // So yes, we can use settings.use() if we use the Vencord settings API correctly.
    const s = settings.use();

    return (
        <div style={{ padding: "16px", display: "flex", flexDirection: "column", gap: "16px" }}>
            <Heading tag="h2">Plex Authentication</Heading>
            <PlexAuthSection />

            <Divider />

            <Heading tag="h2">Display Settings</Heading>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
                <Card>
                    <Heading tag="h3">Movies & TV</Heading>
                    <SwitchItem
                        value={s.showDuration}
                        onChange={v => settings.store.showDuration = v}
                        note="Show duration (e.g. '2 hr 10 min')"
                    >
                        Show Duration
                    </SwitchItem>
                    <SwitchItem
                        value={s.showGenres}
                        onChange={v => settings.store.showGenres = v}
                        note="Show specific genres"
                    >
                        Show Genres
                    </SwitchItem>
                    <SwitchItem
                        value={s.showYear}
                        onChange={v => settings.store.showYear = v}
                        note="Show release year"
                    >
                        Show Year
                    </SwitchItem>
                </Card>

                <Card>
                    <Heading tag="h3">Appearance</Heading>
                    <SwitchItem
                        value={s.showPosters}
                        onChange={v => settings.store.showPosters = v}
                        note="Show media posters"
                    >
                        Large Posters
                    </SwitchItem>

                    <div style={{ marginTop: 16 }}>
                        <Forms.FormTitle>Progress Display</Forms.FormTitle>
                        <Select
                            value={s.progressMode}
                            options={[
                                { label: "Progress Bar", value: "bar" },
                                { label: "Elapsed Time", value: "elapsed" },
                                { label: "Hidden", value: "off" }
                            ]}
                            select={v => settings.store.progressMode = v}
                        />
                    </div>
                </Card>
            </div>

            <Divider />

            <Heading tag="h2">Advanced</Heading>
            <Card>
                <SwitchItem
                    value={s.buttonsEnabled}
                    onChange={v => settings.store.buttonsEnabled = v}
                    note="Show IMDb/TMDB buttons for movies"
                >
                    Show Buttons
                </SwitchItem>
                <div style={{ marginTop: 16 }}>
                    <Forms.FormTitle>Discord Application ID</Forms.FormTitle>
                    <TextInput
                        value={s.appID}
                        onChange={v => settings.store.appID = v}
                        placeholder="000000000000000000"
                    />
                </div>
            </Card>
        </div>
    );
}

// Helper for Switch with Label
function SwitchItem({ children, value, onChange, note }: any) {
    return (
        <Forms.FormItem title={children} note={note} style={{ marginBottom: 16 }}>
            <Switch checked={value} onChange={onChange} />
        </Forms.FormItem>
    );
}

// Moved from index.tsx and adapted
function PlexAuthSection() {
    type AuthState = "idle" | "authorizing" | "success" | "error";
    const s = settings.use();

    const [authState, setAuthState] = React.useState<AuthState>("idle");
    const [errorMessage, setErrorMessage] = React.useState("");
    const [discoveredServers, setDiscoveredServers] = React.useState<Array<{ name: string; url: string; owned: boolean; }>>([]);
    const [selectedServer, setSelectedServer] = React.useState("");

    // Check auth on mount
    React.useEffect(() => {
        if (s.plexToken && s.username && s.serverUrl) {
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
    }

    // ... (Logik für handleSignIn, pollAuthStatus, discoverServers hier einfügen)
    // Ich kopiere die Logik im nächsten Schritt rein, um die Datei übersichtlich zu halten für den ersten Write.

    // Placeholder Render
    if (authState === "success") {
        return (
            <Card style={{ backgroundColor: "var(--background-secondary)", borderColor: "var(--text-positive)" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                        <Heading tag="h3" style={{ color: "var(--text-positive)", margin: 0 }}>Authenticated</Heading>
                        <div style={{ opacity: 0.8 }}>Logged in as <strong>{s.username}</strong></div>
                    </div>
                    <Button color={Button.Colors.RED} size={Button.Sizes.SMALL} onClick={handleSignOut}>Sign Out</Button>
                </div>
            </Card>
        );
    }

    return (
        <Card>
            <div style={{ textAlign: "center", padding: "16px" }}>
                <Heading tag="h3" style={{ marginBottom: "8px" }}>Connect Plex</Heading>
                <div style={{ marginBottom: "16px", opacity: 0.7 }}>Sign in to automatically configure your server.</div>
                {/* Button Logic will be added */}
                <Button disabled={authState === "authorizing"}>
                    {authState === "authorizing" ? "Connecting..." : "Sign in to Plex"}
                </Button>
            </div>
        </Card>
    );
}
