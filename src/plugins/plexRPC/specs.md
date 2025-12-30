# Plex Rich Presence Plugin für Vencord - Vollständige Spezifikation

## 1. Projektziel

Entwicklung eines Vencord-Plugins, das den aktuellen Wiedergabestatus eines Plex Media Servers direkt in Discord als Rich Presence (RPC) anzeigt. Das Plugin soll ohne externe Zusatzsoftware auskommen und die Bilder über Litterbox hosten, um die Einschränkungen von Discords Bild-Assets zu umgehen.

### Kernfunktionen
- **Automatische Status-Synchronisierung**: Zeigt Filme, Serien und Musik aus Plex in Discord an
- **Poster-Upload**: Automatisches Hosting von Plex-Postern über Litterbox mit intelligentem Caching
- **Keine externen Dependencies**: Vollständig in Vencord integriert, kein separater Service erforderlich
- **Privacy-Fokus**: Token und Server-URLs werden niemals an Discord oder Drittanbieter gesendet

---

## 2. Technische Anforderungen & Stack

### 2.1 Technologie-Stack
* **Framework:** Vencord Plugin System (TypeScript/React)
* **Discord Integration:** Manueller Dispatch über den `FluxDispatcher` mit dem Event `LOCAL_ACTIVITY_UPDATE`
* **Plex API:** Kommunikation mit dem lokalen oder entfernten Plex Server über HTTP/JSON unter Verwendung des `X-Plex-Token`
* **Image Hosting:** [Litterbox (Catbox)](https://litterbox.catbox.moe/) für temporäres Hosting (72h) von Postern
* **Build-Tool:** Vite/Rollup (Vencord Standard)

### 2.2 Discord Application Setup
Das Plugin benötigt eine Discord Application für Rich Presence Assets:

1. **Application erstellen** auf [discord.com/developers/applications](https://discord.com/developers/applications)
2. **Assets hochladen** unter "Rich Presence → Art Assets":
   - `plex-logo` - Plex Logo als Fallback für fehlende Poster
   - `play-icon` - Play-Symbol für Status-Indikator (optional)
   - `pause-icon` - Pause-Symbol für Status-Indikator
3. **Application ID** kopieren für Plugin-Konfiguration

---

## 3. Architektur des Plugins

Das Plugin folgt der Standard-Vencord-Struktur, um CORS-Probleme zu vermeiden und die Leistung zu optimieren:

### 3.1 `index.tsx` (Frontend-Kontext)

**Verantwortlichkeiten:**
* **Settings UI:** Konfigurationsmenü für Server-IP, Token, Benutzername und Anzeige-Präferenzen
* **Presence Controller:** Verwaltet das Intervall (festes 15s) für die Statusaktualisierung
* **Dispatcher:** Sendet das fertige `Activity`-Objekt an Discord
* **State Management:** Verwaltet den aktuellen Wiedergabestatus und verhindert redundante Updates

**Settings-Struktur:**
```typescript
const settings = definePluginSettings({
    enabled: {
        description: "Enable Plex Rich Presence",
        type: OptionType.BOOLEAN,
        default: true,
    },
    serverUrl: {
        description: "Plex Server URL (IP:Port or full URL with https://)",
        type: OptionType.STRING,
        placeholder: "192.168.1.100:32400 or https://xxx.plex.direct:32400",
    },
    plexToken: {
        description: "Plex Authentication Token (never shared with Discord!)",
        type: OptionType.STRING,
        isPassword: true, // Masks input
    },
    username: {
        description: "Plex Username (case-sensitive, must match account name not email)",
        type: OptionType.STRING,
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
        type: OptionType.MULTI_SELECT,
        options: [
            { label: "Movies", value: "movie", default: true },
            { label: "TV Shows", value: "episode", default: true },
            { label: "Music", value: "track", default: true },
        ],
    },
    pauseWhenMinimized: {
        description: "Pause polling when Discord is minimized (Desktop only, opt-in)",
        type: OptionType.BOOLEAN,
        default: false,
    },
});
```

**Helper-Text für Settings:**
- **serverUrl:** "Enter IP:Port for local servers or full https:// URL for remote connections"
- **username:** "⚠️ Must match your Plex account name (not email). Case-sensitive exact match required."
- **plexToken:** "⚠️ This token grants full access to your Plex account. It is stored encrypted and never sent to Discord or third parties."

### 3.2 `native.ts` (Node.js/Electron-Kontext)

**Verantwortlichkeiten:**
* **Plex Fetcher:** Umgeht CORS-Sperren beim Zugriff auf lokale IPs
* **Litterbox Uploader:** Lädt das von Plex abgerufene Poster zu Litterbox hoch und gibt die URL zurück
* **Caching-System:** Speichert bereits hochgeladene Bilder lokal (Mapping: `RatingKey` → `LitterboxURL`)
* **URL-Normalisierung:** Behandelt HTTP/HTTPS automatisch und erkennt Protokoll

**Cache-Struktur:**
```typescript
interface ImageCache {
    [ratingKey: string]: {
        litterboxUrl: string;
        uploadedAt: number; // Timestamp for potential cleanup
        plexThumbUrl: string; // Original Plex URL for re-download detection
    };
}
```

**Cache-Invalidierung:**
- Bei 404-Response von Litterbox URL → Entry aus Cache entfernen und neu hochladen
- Kein proaktives Tracking der 72h-Ablaufzeit (nur reaktiv auf 404)

---

## 4. Kern-Logik & Datenverarbeitung

### 4.1 Media-Typen Mapping

```typescript
const MEDIA_TYPE_ACTIVITY = {
    movie: "WATCHING",
    episode: "WATCHING",
    track: "LISTENING",
} as const;
```

**Anzeige-Format:**
- **Movie:** "Movie Title (2024)" oder "Movie Title" (Jahr optional via Setting)
- **Episode:** "Series Name - S01E05 - Episode Title"
  - Bei fehlendem Episodentitel: "Series Name - S01E05"
  - Bei fehlenden Season/Episode-Nummern: "Series Name - Episode Title"
  - Titel-Truncation wenn nötig (Discord Limit: ~128 Zeichen)
- **Music Track:** "Song Title - Artist - Album"
  - Kein Album: "Song Title - Artist"
  - Featured Artists: Nur Hauptartist anzeigen
  - Compilations/Various Artists: Artist-Feld wie von Plex bereitgestellt

### 4.2 Zeitstempel-Berechnung

**Für Playing-Status:**
```typescript
const startTimestamp = Date.now() - viewOffset;
// viewOffset ist in Millisekunden von Plex API
```

**Für Paused-Status:**
```typescript
// Anzeige: "Paused at 45:30 / 2:15:00" im state-Feld
const elapsed = formatTime(viewOffset);
const total = formatTime(duration);
state = `⏸ Paused at ${elapsed} / ${total}`;
```

**Music Tracks:**
- Zeigen Fortschrittsbalken/Zeitstempel wie Movies und TV Shows

### 4.3 Buttons-Konfiguration

**Priorität + Anzeige-Logik:**
1. **Beide IDs vorhanden (IMDb + TMDB):** Zeige beide Buttons
2. **Nur eine ID vorhanden:** Zeige einzelnen Button
3. **Keine IDs vorhanden:** Keine Buttons anzeigen

**GUID-Extraktion:**
Unterstützte Formate via Regex:
```typescript
// IMDb Patterns
imdb://tt1234567
com.plexapp.agents.imdb://tt1234567
com.plexapp.agents.imdb://tt1234567?lang=en

// TMDB Patterns
tmdb://12345
com.plexapp.agents.themoviedb://12345
```

**Button-URLs:**
```typescript
const buttons = [];

if (imdbId && settings.store.buttonsEnabled) {
    buttons.push({
        label: "IMDb",
        url: `https://www.imdb.com/title/${imdbId}/`,
    });
}

if (tmdbId && settings.store.buttonsEnabled) {
    const tmdbType = mediaType === "episode" ? "tv" : "movie";
    buttons.push({
        label: "TMDB",
        url: `https://www.themoviedb.org/${tmdbType}/${tmdbId}`,
    });
}
```

**TMDB URL-Unterscheidung:**
- `movie` → `https://www.themoviedb.org/movie/{id}`
- `episode` → `https://www.themoviedb.org/tv/{id}`
- Später testen ob Plex TMDB IDs für Shows vs. einzelne Episodes unterscheidet

---

## 5. Plex API Integration

### 5.1 Endpoint: `/status/sessions`

**Request:**
```typescript
const url = `${normalizedServerUrl}/status/sessions?X-Plex-Token=${plexToken}`;
const headers = { "Accept": "application/json" };
```

**Server-URL Normalisierung:**
```typescript
function normalizeServerUrl(input: string): string {
    // Akzeptiert:
    // - "192.168.1.100:32400" → "http://192.168.1.100:32400"
    // - "http://192.168.1.100:32400" → "http://192.168.1.100:32400"
    // - "https://xxx.plex.direct:32400" → "https://xxx.plex.direct:32400"
    
    if (!input.startsWith("http://") && !input.startsWith("https://")) {
        return `http://${input}`;
    }
    return input;
}
```

### 5.2 Session-Filterung

**Benutzer-Match:**
```typescript
// Exakte case-sensitive Übereinstimmung
const userSession = sessions.find(
    session => session.User?.title === settings.store.username
);
```

**Multiple Sessions (gleicher Benutzer):**
Wenn mehrere Sessions für denselben User existieren:
1. **Priorität 1:** Sessions mit `Player.state === "playing"` (aktuell abgespielt)
2. **Priorität 2:** Erste Session in Array (falls alle paused/buffering)

```typescript
const activeSessions = sessions.filter(s => s.User?.title === username);
const playingSession = activeSessions.find(s => s.Player?.state === "playing");
const selectedSession = playingSession || activeSessions[0];
```

### 5.3 Poster-Download von Plex

**Plex Thumb URL:**
```typescript
// Plex unterstützt Transformation-Parameter
const thumbUrl = session.Metadata.thumb; // z.B. "/library/metadata/12345/thumb"

// Mit Plex-Server URL kombinieren:
const fullThumbUrl = `${serverUrl}${thumbUrl}?X-Plex-Token=${token}`;

// Falls Plex Resize-Parameter unterstützt (zu testen):
const optimizedUrl = `${fullThumbUrl}&width=256&height=256`;
```

**Download + Upload zu Litterbox:**
1. Prüfe Cache: Wenn `ratingKey` bereits existiert, verwende gecachte Litterbox URL
2. Falls nicht im Cache: Download Bild von Plex
3. Upload zu Litterbox (FormData mit 72h Retention)
4. Speichere Litterbox URL in Cache
5. Bei 404 von Litterbox URL: Cache-Entry löschen, Schritte 2-4 wiederholen

---

## 6. Error Handling & Resilience

### 6.1 Plex Server Unreachable

**Retry-Strategie mit Exponential Backoff:**
```typescript
let retryCount = 0;
const MAX_RETRIES = 3;
const RETRY_DELAYS = [15000, 30000, 60000]; // 15s, 30s, 60s

async function fetchPlexSession() {
    try {
        const response = await fetch(plexUrl);
        retryCount = 0; // Reset on success
        return response;
    } catch (error) {
        if (retryCount < MAX_RETRIES) {
            const delay = RETRY_DELAYS[retryCount];
            retryCount++;
            setTimeout(fetchPlexSession, delay);
        } else {
            // Clear presence after 3 failed attempts
            setActivity(null);
            retryCount = 0;
        }
    }
}
```

### 6.2 Litterbox Upload Failure

**Graceful Degradation:**
```typescript
async function getActivityWithPoster() {
    let posterUrl;
    
    try {
        posterUrl = await getLitterboxUrl(ratingKey, plexThumbUrl);
    } catch (error) {
        logger.warn("Litterbox upload failed, using Plex logo fallback", error);
        posterUrl = await getApplicationAsset("plex-logo");
    }
    
    // Activity mit posterUrl erstellen
}
```

**Fallback-Hierarchie:**
1. **Primär:** Gecachte Litterbox URL (falls vorhanden und gültig)
2. **Sekundär:** Neu hochgeladene Litterbox URL
3. **Fallback:** Discord Application Asset `plex-logo`

### 6.3 Token/Connection Validation

**"Test Connection" Button in Settings:**
```typescript
async function validatePlexConnection(): Promise<{success: boolean, error?: string}> {
    try {
        // 1. Test basic connectivity
        const sessionsResponse = await fetch(
            `${serverUrl}/status/sessions?X-Plex-Token=${token}`,
            { headers: { "Accept": "application/json" } }
        );
        
        if (!sessionsResponse.ok) {
            return { success: false, error: `HTTP ${sessionsResponse.status}: Server unreachable` };
        }
        
        // 2. Validate token via /identity endpoint
        const identityResponse = await fetch(
            `${serverUrl}/identity?X-Plex-Token=${token}`,
            { headers: { "Accept": "application/json" } }
        );
        
        if (!identityResponse.ok) {
            return { success: false, error: "Invalid Plex token" };
        }
        
        return { success: true };
    } catch (error) {
        return { success: false, error: `Network error: ${error.message}` };
    }
}
```

UI zeigt detaillierte Fehlermeldungen:
- ✅ "Connection successful!"
- ❌ "Server unreachable - check URL and network"
- ❌ "Invalid token - please verify your Plex token"
- ❌ "Network error: [details]"

---

## 7. Caching & Performance

### 7.1 Image Cache

**Struktur:**
```typescript
// Persistent über Vencord Settings (automatisch gespeichert)
interface ImageCacheEntry {
    litterboxUrl: string;
    uploadedAt: number;
    plexThumbUrl: string;
}

const imageCache = new Map<string, ImageCacheEntry>();
```

**Invalidierung:**
```typescript
async function getLitterboxUrl(ratingKey: string, plexThumbUrl: string): Promise<string> {
    const cached = imageCache.get(ratingKey);
    
    if (cached) {
        // Verify Litterbox URL is still valid
        const isValid = await checkUrlValid(cached.litterboxUrl);
        if (isValid) {
            return cached.litterboxUrl;
        } else {
            // Remove invalid entry
            imageCache.delete(ratingKey);
        }
    }
    
    // Download from Plex and upload to Litterbox
    const imageBlob = await fetchPlexImage(plexThumbUrl);
    const litterboxUrl = await uploadToLitterbox(imageBlob);
    
    imageCache.set(ratingKey, {
        litterboxUrl,
        uploadedAt: Date.now(),
        plexThumbUrl,
    });
    
    return litterboxUrl;
}
```

### 7.2 Polling-Strategie

**Festes 15-Sekunden-Intervall:**
```typescript
let updateInterval: NodeJS.Timeout;

function start() {
    this.updatePresence();
    updateInterval = setInterval(() => {
        this.updatePresence();
    }, 15000);
}

function stop() {
    clearInterval(updateInterval);
    setActivity(null); // Clear presence
}
```

**"Pause When Minimized" (Desktop-only, opt-in):**
```typescript
if (settings.store.pauseWhenMinimized && isDesktop) {
    // Only available on Electron/Desktop
    const { app } = require("electron").remote;
    
    app.on("browser-window-blur", () => {
        clearInterval(updateInterval);
    });
    
    app.on("browser-window-focus", () => {
        updateInterval = setInterval(updatePresence, 15000);
    });
}
```

### 7.3 Rapid Media Switching

**Queue Management:**
```typescript
let currentUploadController: AbortController | null = null;

async function updatePresence() {
    // Cancel pending upload if media changed
    if (currentUploadController) {
        currentUploadController.abort();
    }
    
    currentUploadController = new AbortController();
    
    try {
        const activity = await getActivity(currentUploadController.signal);
        setActivity(activity);
    } catch (error) {
        if (error.name === "AbortError") {
            // Upload was cancelled, ignore
            return;
        }
        throw error;
    } finally {
        currentUploadController = null;
    }
}
```

**Strategie:** Warte auf Upload-Completion bevor Presence aktualisiert wird, aber cancelle vorherige Uploads bei Media-Wechsel.

---

## 8. Discord Rich Presence Activity-Objekt

### 8.1 Activity Structure

```typescript
interface PlexActivity extends Activity {
    application_id: string; // Discord App ID
    name: string; // "Watching [Title]" oder "Listening to [Artist]"
    details: string; // Media title
    state: string; // "S01E05" oder "Artist - Album" oder "Paused at X/Y"
    type: ActivityType.WATCHING | ActivityType.LISTENING;
    assets: {
        large_image: string; // Litterbox URL oder plex-logo Asset
        large_text?: string; // Hover text (e.g., "Movie Title (2024)")
        small_image?: string; // pause-icon oder play-icon
        small_text?: string; // "Paused" oder "Playing"
    };
    timestamps?: {
        start?: number; // Date.now() - viewOffset (only when playing)
    };
    buttons?: string[]; // ["IMDb", "TMDB"]
    metadata?: {
        button_urls?: string[]; 
    };
}
```

### 8.2 Activity Examples

**Playing Movie:**
```typescript
{
    application_id: DISCORD_APP_ID,
    name: "Watching Inception",
    details: "Inception",
    state: "2010 · Sci-Fi", // (if showYear enabled)
    type: ActivityType.WATCHING,
    assets: {
        large_image: "https://litterbox.catbox.moe/abc123.jpg",
        large_text: "Inception (2010)",
        small_image: await getApplicationAsset("play-icon"),
        small_text: "Playing",
    },
    timestamps: {
        start: Date.now() - viewOffset,
    },
    buttons: ["IMDb", "TMDB"],
    metadata: {
        button_urls: [
            "https://www.imdb.com/title/tt1375666/",
            "https://www.themoviedb.org/movie/27205"
        ],
    },
}
```

**Paused TV Episode (pauseIconMode: "both"):**
```typescript
{
    application_id: DISCORD_APP_ID,
    name: "Watching Breaking Bad",
    details: "Breaking Bad",
    state: "⏸ Paused at 23:15 / 47:30 · S01E01 - Pilot",
    type: ActivityType.WATCHING,
    assets: {
        large_image: "https://litterbox.catbox.moe/xyz789.jpg",
        large_text: "Breaking Bad - S01E01",
        small_image: await getApplicationAsset("pause-icon"),
        small_text: "Paused",
    },
    // NO timestamps when paused
    buttons: ["TMDB"],
    metadata: {
        button_urls: ["https://www.themoviedb.org/tv/1396"],
    },
}
```

**Listening to Music:**
```typescript
{
    application_id: DISCORD_APP_ID,
    name: "Listening to Pink Floyd",
    details: "Wish You Were Here",
    state: "Pink Floyd · Wish You Were Here",
    type: ActivityType.LISTENING,
    assets: {
        large_image: "https://litterbox.catbox.moe/music123.jpg",
        large_text: "Wish You Were Here - Pink Floyd",
    },
    timestamps: {
        start: Date.now() - viewOffset,
    },
    // Music typically doesn't have IMDb/TMDB buttons
}
```

---

## 9. Logging & Debugging

### 9.1 Logger Setup

```typescript
import { Logger } from "@utils/Logger";
const logger = new Logger("PlexRPC");
```

### 9.2 Log-Levels

**Development (immer aktiv):**
```typescript
logger.error("Critical error", errorObject);
logger.warn("Warning message", context);
```

**Production:**
- Errors und Warnings werden immer geloggt
- Keine Debug-Logs in Production (außer bei Vencord Developer Mode)

**Beispiel-Logs:**
```typescript
// Successful presence update
logger.info("Updated presence", { mediaType, title, username });

// Failed Litterbox upload
logger.warn("Litterbox upload failed, using fallback", { ratingKey, error });

// Plex API error
logger.error("Failed to fetch Plex sessions", { serverUrl, statusCode, error });

// Invalid token
logger.error("Plex authentication failed - invalid token", { serverUrl });
```

---

## 10. Wichtige Code-Schnipsel

### 10.1 Discord RPC Update (Dispatcher)

```typescript
function setActivity(activity: Activity | null) {
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        activity,
        socketId: "PlexRPC",
    });
}
```

### 10.2 Litterbox Upload

```typescript
async function uploadToLitterbox(imageBlob: Blob): Promise<string> {
    const formData = new FormData();
    formData.append("reqtype", "fileupload");
    formData.append("time", "72h");
    formData.append("fileToUpload", imageBlob, "poster.png");

    const response = await fetch("https://litterbox.catbox.moe/resources/internals/api.php", {
        method: "POST",
        body: formData,
    });

    if (!response.ok) {
        throw new Error(`Litterbox upload failed: ${response.status}`);
    }

    return response.text(); // Returns direct URL
}
```

### 10.3 Plex API Abfrage

```typescript
async function fetchCurrentSession(): Promise<PlexSession | null> {
    const url = `${normalizeServerUrl(settings.store.serverUrl)}/status/sessions`;
    const params = new URLSearchParams({ "X-Plex-Token": settings.store.plexToken });
    
    const response = await fetch(`${url}?${params}`, {
        headers: { "Accept": "application/json" },
    });

    if (!response.ok) {
        throw new Error(`Plex API error: ${response.status}`);
    }

    const data = await response.json();
    const sessions = data.MediaContainer?.Metadata || [];
    
    // Filter by username
    const userSessions = sessions.filter(s => s.User?.title === settings.store.username);
    
    // Prioritize playing over paused
    return userSessions.find(s => s.Player?.state === "playing") || userSessions[0] || null;
}
```

### 10.4 GUID Extraction (IMDb/TMDB)

```typescript
function extractGuids(session: PlexSession): { imdbId?: string; tmdbId?: string } {
    const guids = session.Metadata?.Guid || [];
    
    let imdbId: string | undefined;
    let tmdbId: string | undefined;
    
    for (const guid of guids) {
        // IMDb patterns
        const imdbMatch = guid.id?.match(/(?:imdb:\/\/|agents\.imdb:\/\/)([tt0-9]+)/);
        if (imdbMatch) {
            imdbId = imdbMatch[1];
        }
        
        // TMDB patterns
        const tmdbMatch = guid.id?.match(/(?:tmdb:\/\/|themoviedb:\/\/)(\d+)/);
        if (tmdbMatch) {
            tmdbId = tmdbMatch[1];
        }
    }
    
    return { imdbId, tmdbId };
}
```

---

## 11. Privacy & Sicherheit

### 11.1 Token-Speicherung

**Encrypted Storage:**
- Plex Token wird via `definePluginSettings` mit `OptionType.STRING` gespeichert
- Vencord speichert Settings verschlüsselt in der lokalen Datenbank
- Token wird **niemals** an Discord oder externe Services gesendet

**UI-Warnung in Settings:**
```typescript
settingsAboutComponent() {
    return (
        <Card>
            <Forms.FormTitle>🔒 Security Notice</Forms.FormTitle>
            <Forms.FormText>
                Your Plex token grants full access to your Plex account. 
                It is stored encrypted locally and <strong>never sent to Discord 
                or any third party</strong>. Only your local Plex server and 
                Litterbox (for image uploads) receive data.
            </Forms.FormText>
        </Card>
    );
}
```

### 11.2 Daten-Minimierung

**Was wird wohin gesendet:**
- **An Plex Server:** Token (zur Authentifizierung), keine anderen Daten
- **An Litterbox:** Nur Poster-Bilder (keine Metadaten, keine persönlichen Infos)
- **An Discord:** Nur das fertige Activity-Objekt (Titel, Künstler, Litterbox-URLs, externe Links)
  - **NICHT** enthalten: Plex Token, Server-URL, Benutzername, Plex Session-IDs

---

## 12. Referenzen

### 12.1 Vencord Plugins als Vorbilder
* **lastfmRichPresence** (`src/plugins/lastfmRichPresence/index.tsx`)
  - Settings mit API-Key Speicherung
  - Intervall-basierte Polling-Strategie
  - Discord Activity Dispatch
  - Privacy Mode (hideWithSpotify/hideWithActivity)
  
* **customRPC** (`src/plugins/customRPC/index.tsx`)
  - Discord Application Assets via `ApplicationAssetUtils.fetchAssetIds()`
  - Button-Konfiguration
  - Custom Activity-Objekte

### 12.2 Externe Referenzen
* **Vencord GitHub:** [Vendicated/Vencord](https://github.com/Vendicated/Vencord)
* **Plex API Dokumentation:** Fokus auf `/status/sessions` und `/identity` Endpoints
* **Vorbild-Projekt:** [phin05/discord-rich-presence-plex](https://github.com/phin05/discord-rich-presence-plex) (Python)
  - Status Icon Implementation
  - Poster-Handling mit Imgur/Litterbox
  - Pause/Play Status-Logik

### 12.3 API-Endpoints
* **Plex API Base:** `http(s)://{serverUrl}`
* **Sessions:** `/status/sessions?X-Plex-Token={token}`
* **Identity Validation:** `/identity?X-Plex-Token={token}`
* **Poster Thumbnail:** `/library/metadata/{ratingKey}/thumb?X-Plex-Token={token}`
* **Litterbox Upload:** `https://litterbox.catbox.moe/resources/internals/api.php`

---

## 13. Offene Fragen & Später Testen

1. **Q44:** Plex viewOffset Format (Millisekunden vs. Sekunden) - zur Laufzeit validieren
2. **Q35:** TMDB URLs für TV Shows - prüfen ob Plex separate IDs für Shows vs. Episodes zurückgibt
3. **Plex Image Resize:** Testen ob `?width=256&height=256` Parameter von Plex unterstützt werden
4. **Electron API Verfügbarkeit:** Prüfen ob `pauseWhenMinimized` Feature in Vencord/Electron Context funktioniert

---

## 14. Zusammenfassung: Technische Entscheidungen

| Aspekt | Entscheidung | Begründung |
|--------|-------------|------------|
| **Polling-Intervall** | Fixed 15s | Einfach, vorhersehbar, ausreichend responsiv |
| **Image Caching** | Reaktiv (404-basiert) | Vermeidet komplexe Timestamp-Tracking-Logik |
| **Fallback-Image** | Discord Application Asset | Zuverlässiger als externe CDN-Links |
| **Token-Speicherung** | Vencord Encrypted Settings | Folgt Vencord Best Practices (wie Last.fm Plugin) |
| **Upload-Queue** | Wait for completion + Cancel on change | Balance zwischen Aktualität und Performance |
| **Retry-Strategie** | 3 attempts with exponential backoff | Toleriert temporäre Netzwerkprobleme |
| **Username-Match** | Exakte Übereinstimmung | Verhindert Fehler bei ähnlichen Usernamen |
| **Multi-Session Priority** | Playing > First in array | Best user experience bei Multi-Device-Nutzung |
| **Pause-Display** | Configurable (icon/text/both) | Maximale Flexibilität für User Preference |
| **Media-Type-Filter** | Per-Type Toggle + Master Toggle | Granulare Kontrolle über Anzeige |

---

## 15. Nächste Schritte (Implementation)

1. **Setup Discord Application** und Assets hochladen
2. **Implementierung `native.ts`:**
   - Plex API Fetcher mit Auto-Normalisierung
   - Litterbox Uploader
   - Image Cache mit Persistence
3. **Implementierung `index.tsx`:**
   - Settings UI mit allen Optionen
   - Polling-Controller mit 15s Intervall
   - Activity-Builder für alle Media-Types
   - GUID-Extraktion und Button-Generierung
4. **Error Handling:**
   - Retry-Logik für Plex API
   - Fallback für Litterbox-Fehler
   - Validation für Settings
5. **Testing:**
   - Verschiedene Media-Types (Movie, Episode, Track)
   - Pause/Resume-Zustände
   - Rapid Media Switching
   - Netzwerk-Fehler-Szenarien
   - Cache-Invalidierung

---

**Version:** 1.0  
**Datum:** 2025-12-30  
**Status:** Specification Complete - Ready for Implementation