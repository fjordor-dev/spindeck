# SpinDeck

A local-first visual music library and listening journal for Obsidian. Browse large album collections with fast pagination, track spins and ratings, follow listening lists and challenges, and keep everything stored as clean, portable Markdown notes.

## Features

- **Visual Album Grid, List & Artist Views:** Browse square 1:1 album covers with lazy loading and pagination built for libraries with thousands of albums, switch to a compact list, or explore discographies by artist A–Z.
- **Lists & Challenges:** Turn ordinary Markdown lists (such as top-album lists or personal listening challenges) into visual progress boards with next-up suggestions and synced ratings.
- **Pick Random:** Filter by rating status, format, genre, or decade and pick a random album from your collection.
- **Flexible Ratings & Listening Log:** Supports 1–5, 1–6, and 1–10 rating scales (with half-steps), spin tracking, annual listening goals, and optional Daily Note mirroring.
- **Zero-Config Online Search & Preview:** Search albums via MusicBrainz, Cover Art Archive, and iTunes with no API key required, and preview or edit metadata and YAML before creating a note.
- **Offline Covers & Full Offline Mode:** Download validated album covers locally into your vault, or turn off online search completely to work 100% offline.
- **Custom Structure:** Supports both English and Swedish metadata schemas, custom filename templates (including artist subfolders), custom statuses, and custom formats.

## Installation

### Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](../../releases).
2. Create a folder at `<your-vault>/.obsidian/plugins/spindeck/`.
3. Copy the three files into that folder.
4. Reload Obsidian and enable **SpinDeck** under **Settings -> Community plugins**.

## Privacy & Networking

SpinDeck is local-first and sends **no vault contents, personal notes, ratings, listening logs, or telemetry** to any external service. Online lookups are strictly user-initiated and can be disabled in settings.

| Destination | Purpose |
| --- | --- |
| `musicbrainz.org` | User-initiated album and artist metadata searches |
| `coverartarchive.org` | Cover previews and optional local cover downloads |
| `itunes.apple.com` | Fast album search and high-resolution cover artwork |

## License & Attribution

Released under the [MIT License](LICENSE).

SpinDeck is an independent community plugin and is not affiliated with Obsidian, MusicBrainz, or Apple/iTunes. Album metadata and cover artwork belong to their respective rights holders.
