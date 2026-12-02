# SpinDeck for Obsidian

**SpinDeck** is a visual music library, album tracker, and listening log for Obsidian. Manage your vinyl, CD, digital, and bootleg collections directly from plain Markdown notes in your vault — with local cover storage, listening goals, lists & challenges, and fast metadata tools.

![SpinDeck Library Overview](assets/library-overview.png)

## Features

- **Visual Album Library:** Browse your collection in Grid, List, or Artist view with instant search and filters for **❤️ Favorites**, rating status, listening status, format, genre, and decade — plus a one-click **↺ Reset filters** button.
- **Listening Log & Goals:** Track your annual listening goal, log spins (`+1 Spin`), rate albums on your preferred scale, note favorite tracks, and record dated listening sessions.
- **Sidebar Cover Picker & Bulk Fetch:** Pick from up to 6 album covers via iTunes and MusicBrainz, paste a custom image URL, or fetch missing covers across your entire library in one go. Covers can be saved locally in your vault.
- **Complete & Edit Metadata:** Edit year, genres, track/disc count, and label/source directly in the sidebar — ideal for bootlegs and incomplete imports — or safely fill empty fields online without overwriting your existing notes.
- **CSV Import (Discogs, RateYourMusic, Tag&Rename & Excel):** Import entire music collections from comma- or semicolon-separated CSV files with automatic format detection, track-row grouping, duplicate detection (`Skip` or `Fill empty fields only`), and rating scaling.
- **Find Album:** Search iTunes (fast & HD covers) or MusicBrainz (deep catalog & record labels), preview results, and add new album notes in seconds — or create entries manually.
- **Lists & Challenges:** Track curated listening lists and challenges (such as Top 100 albums) directly alongside your library.
- **Local-First & Bilingual YAML:** Works seamlessly with standard Markdown notes and supports both English and Swedish frontmatter keys.

## Screenshots

### Cover Picker & Metadata Editor
Fetch or swap album covers directly from the sidebar and edit metadata without opening the note.

![SpinDeck Cover Picker](assets/cover-picker.png)

### Find Album (iTunes & MusicBrainz)
Search online catalogs for fast cover art, track counts, and record labels, or create custom entries manually.

![SpinDeck Find Album](assets/find-album.png)

### Lists & Challenges
Keep track of listening challenges, ranked lists, and progress across your collection.

![SpinDeck Lists & Challenges](assets/lists-challenges.png)

## Installation

### From Obsidian Community Plugins
1. Open **Settings → Community plugins** in Obsidian.
2. Click **Browse** and search for **SpinDeck**.
3. Click **Install**, then **Enable**.

### Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/fjordor-dev/spindeck/releases).
2. Copy them into `<your-vault>/.obsidian/plugins/spindeck/`.
3. Reload Obsidian and enable **SpinDeck** under **Settings → Community plugins**.

## Configuration

Open **Settings → SpinDeck** to customize:
- **Albums folder:** Where SpinDeck reads and creates album notes.
- **Covers folder & local storage:** Automatically download and store album art locally in your vault.
- **Rating scale & listening goal:** Tailor your rating system and yearly album target.
- **Online search:** Toggle iTunes / MusicBrainz lookups on or off.

## Part of the Deck Trio
- **[ReadDeck](https://github.com/fjordor-dev/readdeck)** — Book library & reading tracker
- **[WatchDeck](https://github.com/fjordor-dev/watchdeck)** — Movie & TV tracker
- **[SpinDeck](https://github.com/fjordor-dev/spindeck)** — Music album library & listening log

## Support

If you find SpinDeck useful, you can support its development here:

[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/fjordor)

---

## Part of the Deck Suite

A collection of local-first visual library plugins for Obsidian ? vibe-coded with AI assistance.

- **[ReadDeck](https://github.com/fjordor-dev/readdeck)** ? Visual book library & built-in EPUB reader
- **[WatchDeck](https://github.com/fjordor-dev/watchdeck)** ? Visual movie & TV series library
- **[SpinDeck](https://github.com/fjordor-dev/spindeck)** ? Visual music library & listening log
- **[RecipeDeck](https://github.com/fjordor-dev/recipedeck)** ? Visual recipe library & kitchen companion
- **[PlantDeck](https://github.com/fjordor-dev/plantdeck)** ? Visual indoor plant library & care tracker
