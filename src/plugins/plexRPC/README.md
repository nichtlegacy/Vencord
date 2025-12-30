# PlexRPC

A Vencord plugin that displays your Plex Media Server playback status as Discord Rich Presence.

> **Inspired by** [discord-rich-presence-plex](https://github.com/phin05/discord-rich-presence-plex) by phin05. This plugin brings similar functionality and design directly into Vencord, eliminating the need for external Python scripts or services.

## ✨ Features

- **📺 Full Media Support**: Movies, TV shows, and music tracks
- **🖼️ Poster Display**: Automatic poster uploads with transparent padding for perfect square display
- **⏸️ Pause Detection**: Shows elapsed time and "Paused" status when media is paused
- **🔗 External Links**: IMDb and TMDB buttons for movies and TV shows
- **🎯 No External Dependencies**: Everything runs within Vencord - no Python, no external services
- **🔒 Privacy First**: Your Plex token never leaves your device, only sent to your local Plex server
- **💾 Smart Caching**: Uploaded posters are cached to avoid redundant uploads

## 🎬 Examples

### Playing a Movie
- **Details**: Movie Title (Year)
- **State**: Runtime · Genres
- **Progress**: Live progress bar
- **Buttons**: IMDb, TMDB

### Watching a TV Show
- **Details**: Series Name (Year)
- **State**: S01E05 · Episode Title
- **Progress**: Live progress bar during playback

### Paused State
- **Details**: Media Title
- **State**: Original info · MM:SS elapsed · Paused
- **Progress**: No progress bar (frozen)

### Listening to Music
- **Details**: Track Title
- **State**: Artist · Album
- **Progress**: Live progress bar

## 📋 Requirements

### Discord Application Setup

1. Go to [Discord Developer Portal](https://discord.com/developers/applications)
2. Create a new application
3. Navigate to **Rich Presence → Art Assets**
4. Upload the required asset:
   - `pause-icon`: Icon to display when media is paused (recommended: 512x512 PNG)
5. Copy your **Application ID**

### Plex Setup

You need the following information from your Plex account:

- **Server URL**: Your Plex server address (e.g., `192.168.1.100:32400` or `https://xxx.plex.direct:32400`)
- **Plex Token**: Your authentication token ([How to find it](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/))
- **Username**: Your exact Plex username (case-sensitive, not email)

## ⚙️ Configuration

Open Vencord Settings → Plugins → PlexRPC and configure:

### Required Settings
- **Application ID**: Your Discord Application ID
- **Server URL**: Plex server address (supports HTTP and HTTPS)
- **Plex Token**: Your Plex authentication token
- **Username**: Your Plex username (must match exactly)

### Optional Settings
- **Show Year**: Display release year in media details (default: enabled)
- **Show Pause Icon**: Show pause icon when media is paused (default: enabled)
- **Pause Icon Mode**: Choose how to display pause status (icon, text, or both)
- **Buttons Enabled**: Show IMDb/TMDB buttons (default: enabled)
- **Enabled Media Types**: Choose which media types to display (default: all)

## 🔐 Privacy & Security

**Your Plex token is safe:**
- Stored locally and encrypted by Vencord
- **Never** sent to Discord or any third party
- Only transmitted to your configured Plex server
- Images are uploaded to [Litterbox](https://litterbox.catbox.moe/) (72h retention) without any personal metadata

**What gets sent where:**
- **To Plex Server**: Only your authentication token
- **To Litterbox**: Only poster images (no metadata)
- **To Discord**: Only the formatted activity (title, status, poster URL, external links)

## 🛠️ Technical Details

### Architecture

The plugin consists of two main components:

1. **Frontend (`index.tsx`)**: Handles settings UI, polling interval (every 15 seconds), and Discord activity dispatch
2. **Native Module (`native.ts`)**: Bypasses CORS restrictions, fetches Plex sessions, handles image processing and uploads

### Image Processing

Posters are automatically processed to fit Discord's 1:1 Rich Presence format:
- Original poster (2:3 aspect ratio) is downloaded from Plex
- Transparent padding is added using Electron's `nativeImage` API to create a square image
- Processed image is uploaded to Litterbox with 72h retention
- URLs are cached to avoid redundant uploads

**No external image libraries required** - everything uses native Electron APIs, inspired by Vencord's `petpet` plugin.

### Session Detection

- Polls Plex server every 15 seconds for active sessions
- Automatically filters by your username
- Prioritizes "playing" sessions over "paused" ones if multiple sessions exist
- Clears Rich Presence when no active session is found

### Error Handling

- **Connection Issues**: Exponential backoff retry (15s, 30s, 60s)
- **Failed Uploads**: Falls back to no image rather than crashing
- **Invalid Token**: Clear error messages in logs
- **Missing Data**: Graceful degradation (shows what's available)

## 🎨 Design Philosophy

This plugin aims to replicate the look and functionality of [discord-rich-presence-plex](https://github.com/phin05/discord-rich-presence-plex):

- **Transparent Poster Padding**: Posters are centered with transparent borders to fit Discord's square format
- **Pause State Display**: When paused, shows "MM:SS elapsed · Paused" instead of a progress bar
- **Media Information**: Runtime and genres for movies, episode codes for TV shows
- **External Links**: IMDb/TMDB buttons extracted from Plex metadata GUIDs

## 🙏 Credits

- Original concept and design: [discord-rich-presence-plex](https://github.com/phin05/discord-rich-presence-plex) by [phin05](https://github.com/phin05)
- Vencord plugin implementation: [nichtlegacy](https://github.com/nichtlegacy)
- Image padding technique inspired by Vencord's `petpet` plugin

## 📝 License

This plugin follows Vencord's GPL-3.0 license.
