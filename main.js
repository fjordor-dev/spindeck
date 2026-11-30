const { Plugin, PluginSettingTab, Setting, ItemView, Modal, Notice, Platform, TFile, requestUrl } = require("obsidian");

const VIEW_TYPE_SPINDECK = "spindeck-view";

const STATUS_DEFS = [
  { key: "rotation", sv: "På rotation", en: "In Rotation", aliases: ["på rotation", "in rotation", "listening", "lyssnar", "playing"] },
  { key: "listened", sv: "Lyssnad", en: "Listened", aliases: ["lyssnad", "listened", "completed", "klar", "heard", "done"] },
  { key: "to-listen", sv: "Att lyssna", en: "To Listen", aliases: ["att lyssna", "to listen", "queue", "kö", "want", "want to listen"] },
  { key: "wishlist", sv: "Önskelista", en: "Wishlist", aliases: ["önskelista", "wishlist", "want to buy"] }
];

const DEFAULT_SETTINGS = {
  albumsFolder: "Albums",
  coversFolder: "Attachments/Covers",
  saveCoversLocally: true,
  onlineSearchEnabled: true,
  metadataSchema: "en",
  createArtistSubfolders: true,
  filenameTemplate: "{{artist}} - {{album}}",
  ratingScale: 6,
  defaultStatus: "listened",
  defaultFormat: "FLAC",
  customFormats: "Vinyl, CD, FLAC, MP3, M4A, Spotify, Tidal, Apple Music, Cassette",
  linkArtist: false,
  linkGenre: false,
  annualGoal: 100,
  listsDirection: "bottom-up",
  selectedListPath: "",
  mirrorToDailyNote: false,
  dailyNotesFolder: "Daily Notes",
  dailyNoteFormat: "YYYY-MM-DD",
  dailyNoteHeading: "## 🎧 Listening",
  dailyNoteMirrorProperties: true,
  dailyNoteMirrorBody: true,
  dailyNoteAlbumsProp: "listening",
  pageSize: 60
};

function sanitizeFilename(str) {
  return String(str || "").replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
}

function stripWiki(val) {
  return String(val || "").replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
}

function normalizeStatusKey(raw) {
  const low = String(raw || "").trim().toLowerCase();
  if (!low) return "";
  for (const s of STATUS_DEFS) {
    if (s.key === low || s.sv.toLowerCase() === low || s.en.toLowerCase() === low || s.aliases.includes(low)) {
      return s.key;
    }
  }
  return "";
}

function statusDisplayLabel(key, schema = "en") {
  const def = STATUS_DEFS.find(s => s.key === key);
  if (!def) return "";
  return schema === "sv" ? def.sv : def.en;
}

function parseNumberRating(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  let str = String(raw).trim().replace(",", ".");
  if (str.includes("/")) str = str.split("/")[0].trim();
  const num = parseFloat(str);
  if (isNaN(num) || num <= 0) return null;
  return num;
}

function formatRating(num, scale) {
  if (!num || num <= 0) return "";
  const clean = Number.isInteger(num) ? String(num) : String(num).replace(/\.0$/, "");
  return `${clean}/${scale}`;
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseGenres(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(x => stripWiki(x)).filter(Boolean);
  }
  return String(raw).split(",").map(x => stripWiki(x)).filter(Boolean);
}

function getFormatList(customFormats) {
  return String(customFormats || DEFAULT_SETTINGS.customFormats)
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
}

function insertUnderHeading(content, candidateHeadings, preferredHeading, lineToAdd) {
  const lines = content.split("\n");
  let idx = -1;
  for (const h of candidateHeadings) {
    const low = h.trim().toLowerCase();
    idx = lines.findIndex(l => l.trim().toLowerCase() === low);
    if (idx !== -1) break;
  }
  if (idx !== -1) {
    let insertAt = idx + 1;
    while (insertAt < lines.length && !/^#{1,6}\s+/.test(lines[insertAt])) {
      insertAt++;
    }
    while (insertAt > idx + 1 && lines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    // Remove placeholder empty bullet "- " if it's the only line under the heading
    if (insertAt === idx + 2 && lines[idx + 1].trim() === "-") {
      lines[idx + 1] = lineToAdd;
      return lines.join("\n");
    }
    lines.splice(insertAt, 0, lineToAdd);
    return lines.join("\n");
  }
  return `${content.trimEnd()}\n\n${preferredHeading}\n${lineToAdd}\n`;
}

function extractInnerWikilink(text) {
  if (!text) return "";
  // Handles normal [[Link]] and accidental nested [[Prefix[[Actual Link]] Suffix]]
  const matches = [];
  const re = /\[\[([^\[\]]+)\]\]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const val = m[1].split("|")[0].trim();
    if (val) matches.push(val);
  }
  if (matches.length > 0) return matches[0];
  return "";
}

function extractDateFromText(text) {
  if (!text) return "";
  const m = String(text).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

async function ensureVaultFolder(app, folderPath) {
  const clean = String(folderPath || "").replace(/^\/+|\/+$/g, "");
  if (!clean) return;
  const parts = clean.split("/");
  let cur = "";
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try { await app.vault.createFolder(cur); } catch (e) {}
    }
  }
}

function collectMarkdownFilesIn(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectMarkdownFilesIn(child, out);
  } else if (node instanceof TFile && node.extension === "md") {
    out.push(node);
  }
  return out;
}

function collectFolderPaths(node, out = []) {
  if (!node || !Array.isArray(node.children)) return out;
  if (node.path && node.path !== "/") out.push(node.path);
  for (const child of node.children) {
    if (Array.isArray(child.children)) collectFolderPaths(child, out);
  }
  return out;
}

class SpinDeckPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.registerView(VIEW_TYPE_SPINDECK, leaf => new SpinDeckView(leaf, this));
    this.addRibbonIcon("disc", "Open SpinDeck", () => this.activateView());
    this.addCommand({
      id: "open-spindeck",
      name: "Open SpinDeck Music Library",
      callback: () => this.activateView()
    });
    this.addSettingTab(new SpinDeckSettingTab(this.app, this));
  }

  onunload() {}

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.refreshViews();
  }

  refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SPINDECK)) {
      if (leaf.view && typeof leaf.view.invalidateCache === "function") {
        leaf.view.invalidateCache(true);
      }
    }
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_SPINDECK)[0];
    if (!leaf) {
      leaf = workspace.getLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE_SPINDECK, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  getAlbums() {
    const folder = (this.settings.albumsFolder || "").replace(/^\/+|\/+$/g, "");
    const prefix = folder ? folder + "/" : "";
    const rootNode = folder ? this.app.vault.getAbstractFileByPath(folder) : this.app.vault.getRoot();
    const files = collectMarkdownFilesIn(rootNode || this.app.vault.getRoot());
    const albums = [];

    for (const file of files) {
      const pathLow = file.path.toLowerCase();
      if (
        pathLow.includes("_mallar/") ||
        pathLow.includes("mallar/") ||
        pathLow.includes("templates/")
      ) continue;

      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter;
      if (!fm) continue;

      const typRaw = String(fm.typ || fm.type || "").toLowerCase();
      const inFolder = prefix ? file.path.startsWith(prefix) : false;
      const isAlbum = typRaw === "album" || typRaw === "record" || typRaw === "music" || (inFolder && (fm.album || fm.artist));
      if (!isAlbum) continue;

      const albumTitle = String(fm.album || fm.title || fm.titel || file.basename).trim();
      if (albumTitle.includes("{{")) continue;

      const artist = stripWiki(fm.artist || fm.album_artist || fm.band || "Unknown Artist");
      const yearNum = parseInt(fm["år"] ?? fm.year ?? fm.released ?? "", 10);
      const year = isNaN(yearNum) ? null : yearNum;
      const genres = parseGenres(fm.genre ?? fm.genres);
      const format = String(fm.format || "").trim();
      const rating = parseNumberRating(fm.betyg ?? fm.rating);
      const tracks = parseInt(fm["spårantal"] ?? fm.tracks ?? "", 10);
      const discs = parseInt(fm.skivor ?? fm.discs ?? "", 10);
      const label = String(fm.skivbolag ?? fm.label ?? "").trim();
      const statusKey = normalizeStatusKey(fm.status);
      const spins = parseInt(fm.spelningar ?? fm.spins ?? 0, 10) || 0;
      const lastPlayed = extractDateFromText(fm.senast_spelad ?? fm.last_played ?? fm.lyssnad ?? fm.listened_date ?? "");
      const favTracks = String(fm["favoritspår"] ?? fm.favorite_tracks ?? "").trim();
      const coverRaw = String(fm.cover || fm.omslag || "").trim();
      const favorite = fm.favorite === true || fm.favorit === true || String(fm.favorite ?? fm.favorit ?? "").toLowerCase() === "true";

      albums.push({
        file,
        path: file.path,
        basename: file.basename,
        mtime: file.stat?.mtime || 0,
        album: albumTitle,
        artist,
        year,
        decade: year ? `${Math.floor(year / 10) * 10}s` : "",
        genres,
        format,
        rating,
        tracks: isNaN(tracks) ? null : tracks,
        discs: isNaN(discs) ? null : discs,
        label,
        statusKey,
        spins,
        lastPlayed,
        favTracks,
        coverRaw,
        favorite
      });
    }

    return albums;
  }

  resolveCoverSrc(coverRaw, sourcePath = "") {
    if (!coverRaw) return "";
    const trimmed = String(coverRaw).trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    const clean = stripWiki(trimmed);
    if (!clean) return "";
    const dest = this.app.metadataCache.getFirstLinkpathDest(clean, sourcePath);
    if (dest instanceof TFile) {
      return this.app.vault.getResourcePath(dest);
    }
    return "";
  }

  getListNotes() {
    const files = collectMarkdownFilesIn(this.app.vault.getRoot());
    const candidates = [];

    for (const file of files) {
      const pathLow = file.path.toLowerCase();
      if (pathLow.includes("_mallar/") || pathLow.includes("templates/")) continue;

      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter || {};
      const typRaw = String(fm.typ || fm.type || "").toLowerCase();
      if (typRaw === "album" || typRaw === "bok" || typRaw === "book" || typRaw === "film" || typRaw === "movie") continue;

      const linksCount = (cache?.links || []).length;
      if (linksCount < 3) continue;

      const medCat = String(fm.medie_kategori || fm.media_category || "").toLowerCase();
      const tags = [];
      if (Array.isArray(fm.tags)) tags.push(...fm.tags.map(t => String(t).toLowerCase()));
      else if (typeof fm.tags === "string") tags.push(fm.tags.toLowerCase());
      if (Array.isArray(cache?.tags)) tags.push(...cache.tags.map(t => String(t.tag || "").toLowerCase()));

      const hasMusicSignal =
        medCat === "musik" ||
        medCat === "music" ||
        typRaw === "music-list" ||
        typRaw === "musiklista" ||
        typRaw === "album-list" ||
        tags.some(t => t.includes("musik") || t.includes("music") || t.includes("album")) ||
        /top\s*\d+|1001\s*album|vh1|rolling\s*stone|album.*list/i.test(file.basename);

      if (hasMusicSignal) {
        candidates.push({ file, linksCount, priority: /vh1|top\s*\d+|1001/i.test(file.basename) ? 2 : 1 });
      }
    }

    candidates.sort((a, b) => (b.priority - a.priority) || (b.linksCount - a.linksCount) || a.file.basename.localeCompare(b.file.basename));
    return candidates.map(c => c.file);
  }

  async parseListFile(file, albumsByBase) {
    const raw = await this.app.vault.read(file);
    const lines = raw.split(/\r?\n/);

    let i = 0;
    if (lines[0]?.trim() === "---") {
      i = 1;
      while (i < lines.length && lines[i].trim() !== "---") i++;
      i++;
    }

    const entries = [];
    const usesWikiDates = /\[\[\d{4}-\d{2}-\d{2}\]\]/.test(raw);
    const hasSlashScale = /Betyg:\s*[\d.,]+\s*\/\s*(\d+)/i.exec(raw);
    const detectedScale = hasSlashScale ? parseInt(hasSlashScale[1], 10) : (this.settings.ratingScale || 6);

    while (i < lines.length) {
      const line = lines[i];
      const numMatch = line.match(/^(\d+)\.\s+(.+)$/);
      if (numMatch) {
        const startLine = i;
        const parsedNum = parseInt(numMatch[1], 10);
        const headerText = numMatch[2].trim();
        let j = i + 1;
        let rating = null;
        let ratingLineIdx = -1;
        let dateStr = "";
        let dateLineIdx = -1;
        let comment = "";
        let commentLineIdx = -1;
        let linkTarget = extractInnerWikilink(headerText);

        while (j < lines.length) {
          const sub = lines[j];
          if (/^\d+\.\s+/.test(sub) || /^#{1,6}\s+/.test(sub) || /^#\w+/.test(sub.trim())) break;

          const rM = sub.match(/^[-*]\s*(?:Betyg|Rating)\s*:\s*(.*)$/i);
          if (rM) {
            ratingLineIdx = j;
            rating = parseNumberRating(rM[1]);
          } else {
            const dM = sub.match(/^[-*]\s*(?:Datum(?:\s*\(lyssnat\))?|Date(?:\s*\(listened\))?|Listened)\s*:\s*(.*)$/i);
            if (dM) {
              dateLineIdx = j;
              dateStr = extractDateFromText(dM[1]);
            } else {
              const cM = sub.match(/^[-*]\s*(?:Kommentar|Comment|Notes?)\s*:\s*(.*)$/i);
              if (cM) {
                commentLineIdx = j;
                comment = cM[1].trim();
              } else if (sub.includes("[[")) {
                const found = extractInnerWikilink(sub);
                if (found && !/^\d{4}-\d{2}-\d{2}$/.test(found)) {
                  linkTarget = found;
                }
              }
            }
          }
          j++;
        }

        const seqRank = entries.length + 1;
        const rank = Math.abs(parsedNum - seqRank) > 5 ? seqRank : parsedNum;

        let matchedAlbum = null;
        if (linkTarget) {
          const dest = this.app.metadataCache.getFirstLinkpathDest(linkTarget, file.path);
          if (dest) {
            matchedAlbum = albumsByBase.get(dest.basename.toLowerCase()) || null;
          }
          if (!matchedAlbum) {
            matchedAlbum = albumsByBase.get(linkTarget.toLowerCase()) || null;
          }
        }

        const effectiveRating = rating ?? matchedAlbum?.rating ?? null;
        const listened = Boolean(rating || dateStr || comment);

        entries.push({
          seqIndex: entries.length,
          rank,
          headerText,
          linkTarget,
          matchedAlbum,
          rating,
          effectiveRating,
          dateStr,
          comment,
          listened,
          startLine,
          endLine: j - 1,
          ratingLineIdx,
          dateLineIdx,
          commentLineIdx
        });

        i = j;
        continue;
      }

      // Fallback: plain bullet list of album wikilinks
      const bulletWiki = line.match(/^[-*]\s+(?:\[[ xX]\]\s+)?(.*)$/);
      if (bulletWiki && bulletWiki[1].includes("[[") && !/(?:Betyg|Rating|Datum|Date|Kommentar|Comment)\s*:/i.test(bulletWiki[1])) {
        const linkTarget = extractInnerWikilink(bulletWiki[1]);
        if (linkTarget && !/^\d{4}-\d{2}-\d{2}$/.test(linkTarget)) {
          const dest = this.app.metadataCache.getFirstLinkpathDest(linkTarget, file.path);
          const matchedAlbum = (dest && albumsByBase.get(dest.basename.toLowerCase())) || albumsByBase.get(linkTarget.toLowerCase()) || null;
          const isChecked = /^[-*]\s+\[[xX]\]/.test(line);
          entries.push({
            seqIndex: entries.length,
            rank: entries.length + 1,
            headerText: linkTarget,
            linkTarget,
            matchedAlbum,
            rating: matchedAlbum?.rating || null,
            effectiveRating: matchedAlbum?.rating || null,
            dateStr: matchedAlbum?.lastPlayed || "",
            comment: "",
            listened: isChecked || Boolean(matchedAlbum?.rating || matchedAlbum?.statusKey === "listened"),
            startLine: i,
            endLine: i,
            ratingLineIdx: -1,
            dateLineIdx: -1,
            commentLineIdx: -1
          });
        }
      }
      i++;
    }

    return { file, entries, usesWikiDates, detectedScale };
  }

  async updateListEntry(listFile, entry, { rating, dateStr, comment }) {
    const raw = await this.app.vault.read(listFile);
    const lines = raw.split(/\r?\n/);
    const usesWikiDates = /\[\[\d{4}-\d{2}-\d{2}\]\]/.test(raw);
    const scale = this.settings.ratingScale || 6;

    // Locate block robustly around startLine
    let startIdx = entry.startLine;
    if (!lines[startIdx] || !lines[startIdx].includes(entry.headerText.slice(0, 18))) {
      startIdx = lines.findIndex(l => l.includes(entry.headerText));
    }
    if (startIdx === -1) return false;

    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !/^\d+\.\s+/.test(lines[endIdx]) && !/^#{1,6}\s+/.test(lines[endIdx]) && !/^#\w+/.test(lines[endIdx].trim())) {
      endIdx++;
    }

    const fmtRating = rating && rating > 0
      ? `${String(rating).replace(".", ",")}/${scale}`
      : "";
    const fmtDate = dateStr ? (usesWikiDates ? `[[${dateStr}]]` : dateStr) : "";

    let updatedRating = false;
    let updatedDate = false;
    let updatedComment = false;

    for (let k = startIdx + 1; k < endIdx; k++) {
      if (/^[-*]\s*(?:Betyg|Rating)\s*:/i.test(lines[k])) {
        const prefix = lines[k].match(/^([-*]\s*(?:Betyg|Rating)\s*:)/i)[1];
        lines[k] = fmtRating ? `${prefix} ${fmtRating}` : `${prefix} `;
        updatedRating = true;
      } else if (/^[-*]\s*(?:Datum(?:\s*\(lyssnat\))?|Date(?:\s*\(listened\))?|Listened)\s*:/i.test(lines[k])) {
        const prefix = lines[k].match(/^([-*]\s*(?:Datum(?:\s*\(lyssnat\))?|Date(?:\s*\(listened\))?|Listened)\s*:)/i)[1];
        lines[k] = fmtDate ? `${prefix} ${fmtDate}` : `${prefix} `;
        updatedDate = true;
      } else if (/^[-*]\s*(?:Kommentar|Comment|Notes?)\s*:/i.test(lines[k])) {
        const prefix = lines[k].match(/^([-*]\s*(?:Kommentar|Comment|Notes?)\s*:)/i)[1];
        lines[k] = comment ? `${prefix} ${comment}` : `${prefix} `;
        updatedComment = true;
      }
    }

    // Also tick checkbox if it's a checkbox bullet list
    if (!updatedRating && !updatedDate && !updatedComment && /^[-*]\s+\[[ ]\]/.test(lines[startIdx])) {
      if (rating || dateStr || comment) {
        lines[startIdx] = lines[startIdx].replace(/^([-*]\s+)\[ \]/, "$1[x]");
      }
    }

    await this.app.vault.modify(listFile, lines.join("\n"));
    return true;
  }

  async updateAlbumFields(album, updates) {
    const schema = this.settings.metadataSchema || "en";
    await this.app.fileManager.processFrontMatter(album.file, (fm) => {
      const hasSv = ("typ" in fm) || ("betyg" in fm) || ("år" in fm) || schema === "sv";

      if ("rating" in updates) {
        const key = ("rating" in fm && !("betyg" in fm)) ? "rating" : (hasSv ? "betyg" : "rating");
        fm[key] = updates.rating ? Number(updates.rating) : (hasSv ? 0 : "");
      }
      if ("statusKey" in updates) {
        fm.status = updates.statusKey ? statusDisplayLabel(updates.statusKey, hasSv ? "sv" : "en") : "";
      }
      if ("format" in updates) {
        fm.format = updates.format || "";
      }
      if ("spins" in updates) {
        const key = ("spins" in fm && !("spelningar" in fm)) ? "spins" : (hasSv ? "spelningar" : "spins");
        fm[key] = Number(updates.spins || 0);
      }
      if ("lastPlayed" in updates) {
        const key = ("last_played" in fm && !("senast_spelad" in fm)) ? "last_played" : (hasSv ? "senast_spelad" : "last_played");
        fm[key] = updates.lastPlayed || "";
      }
      if ("favTracks" in updates) {
        const key = ("favorite_tracks" in fm && !("favoritspår" in fm)) ? "favorite_tracks" : (hasSv ? "favoritspår" : "favorite_tracks");
        fm[key] = updates.favTracks || "";
      }
      if ("cover" in updates) {
        const key = ("omslag" in fm && !("cover" in fm)) ? "omslag" : "cover";
        fm[key] = updates.cover || "";
      }
      if ("favorite" in updates) {
        const key = ("favorite" in fm && !("favorit" in fm)) ? "favorite" : (hasSv ? "favorit" : "favorite");
        fm[key] = Boolean(updates.favorite);
      }
      if ("year" in updates) {
        const key = ("year" in fm && !("år" in fm)) ? "year" : (hasSv ? "år" : "year");
        const yNum = parseInt(updates.year, 10);
        fm[key] = isNaN(yNum) ? null : yNum;
      }
      if ("genres" in updates) {
        const list = Array.isArray(updates.genres) ? updates.genres : parseGenres(updates.genres);
        fm.genre = list.length ? list : "";
      }
      if ("tracks" in updates) {
        const key = ("tracks" in fm && !("spårantal" in fm)) ? "tracks" : (hasSv ? "spårantal" : "tracks");
        const tNum = parseInt(updates.tracks, 10);
        fm[key] = isNaN(tNum) ? "" : tNum;
      }
      if ("discs" in updates) {
        const key = ("discs" in fm && !("skivor" in fm)) ? "discs" : (hasSv ? "skivor" : "discs");
        const dNum = parseInt(updates.discs, 10);
        fm[key] = isNaN(dNum) ? "" : dNum;
      }
      if ("label" in updates) {
        const key = ("label" in fm && !("skivbolag" in fm)) ? "label" : (hasSv ? "skivbolag" : "label");
        fm[key] = String(updates.label || "").trim();
      }
    });
  }

  async appendListeningLog(album, { rating, dateStr, comment, incrementSpin = true }) {
    const logDate = dateStr || todayIso();
    const newSpins = incrementSpin ? (album.spins || 0) + 1 : (album.spins || 0);
    const updates = { lastPlayed: logDate };
    if (incrementSpin) updates.spins = newSpins;
    if (rating !== undefined && rating !== null && rating !== "") updates.rating = rating;
    if (!album.statusKey) updates.statusKey = "listened";

    await this.updateAlbumFields(album, updates);

    if (comment && comment.trim()) {
      const content = await this.app.vault.read(album.file);
      const scale = this.settings.ratingScale || 6;
      const ratingTag = rating ? ` *(★ ${formatRating(rating, scale)})*` : "";
      const logLine = `- **${logDate}**${ratingTag}: ${comment.trim()}`;
      if (!content.includes(comment.trim())) {
        const isSv = this.settings.metadataSchema === "sv" || content.includes("## 📝 Noteringar");
        const updated = insertUnderHeading(
          content,
          ["## 📝 Noteringar", "## 🎧 Listening Log", "## 🎧 Lyssningslogg", "## Notes"],
          isSv ? "## 📝 Noteringar" : "## 🎧 Listening Log",
          logLine
        );
        await this.app.vault.modify(album.file, updated);
      }
    }

    await this.mirrorSpinToDailyNote(album, { rating, dateStr: logDate, comment });
  }

  async mirrorSpinToDailyNote(album, { rating, dateStr, comment }) {
    if (!this.settings.mirrorToDailyNote) return;
    try {
      const now = dateStr ? new Date(dateStr + "T12:00:00") : new Date();
      const yyyy = String(now.getFullYear());
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const dd = String(now.getDate()).padStart(2, "0");

      const coreDaily = this.app.internalPlugins?.plugins?.["daily-notes"]?.instance?.options || {};
      const fmt = (this.settings.dailyNoteFormat || coreDaily.format || "YYYY-MM-DD").trim();
      const formatted = typeof window.moment === "function"
        ? window.moment(now).format(fmt)
        : fmt.replace(/YYYY/g, yyyy).replace(/MM/g, mm).replace(/DD/g, dd);

      const baseName = formatted.split("/").pop();
      const folder = (this.settings.dailyNotesFolder || coreDaily.folder || "").replace(/^\/+|\/+$/g, "");
      const dailyRoot = folder ? this.app.vault.getAbstractFileByPath(folder) : this.app.vault.getRoot();
      const allMd = collectMarkdownFilesIn(dailyRoot || this.app.vault.getRoot());

      let file = null;
      if (folder) {
        const matches = allMd.filter(f => f.basename === baseName && f.path.startsWith(folder + "/"));
        matches.sort((a, b) => b.path.split("/").length - a.path.split("/").length);
        file = matches[0] || null;
      }
      if (!file) file = allMd.find(f => f.basename === baseName) || null;

      if (!file) {
        let targetDir = folder;
        if (folder) {
          const yearPrefix = `${folder}/${yyyy}/`;
          const monthSibling = allMd.find(f => {
            if (!f.path.startsWith(yearPrefix)) return false;
            const sub = f.path.slice(yearPrefix.length).split("/")[0] || "";
            return sub.startsWith(mm + " ") || sub === mm;
          });
          if (monthSibling && monthSibling.parent) targetDir = monthSibling.parent.path;
        }
        const relPath = formatted.includes("/") ? formatted : (targetDir ? `${targetDir}/${baseName}` : baseName);
        const fullPath = relPath.endsWith(".md") ? relPath : `${relPath}.md`;
        const parentDir = fullPath.includes("/") ? fullPath.slice(0, fullPath.lastIndexOf("/")) : "";
        if (parentDir) await ensureVaultFolder(this.app, parentDir);
        file = await this.app.vault.create(fullPath, `# ${baseName}\n\n`);
      }

      const albumLink = `[[${album.file.basename}]]`;
      if (this.settings.dailyNoteMirrorProperties !== false) {
        const propKey = (this.settings.dailyNoteAlbumsProp || "listening").trim();
        if (propKey) {
          await this.app.fileManager.processFrontMatter(file, (fm) => {
            let arr = fm[propKey];
            if (!Array.isArray(arr)) arr = arr ? [arr] : [];
            if (!arr.includes(albumLink)) arr.push(albumLink);
            fm[propKey] = arr;
          });
        }
      }

      if (this.settings.dailyNoteMirrorBody !== false) {
        const scale = this.settings.ratingScale || 6;
        const rPart = rating ? ` *(★ ${formatRating(rating, scale)})*` : "";
        const cPart = comment ? `: ${comment.trim()}` : "";
        const entry = `- 🎧 ${albumLink}${rPart}${cPart}`;
        const content = await this.app.vault.read(file);
        const heading = (this.settings.dailyNoteHeading || "").trim();
        const updated = heading
          ? insertUnderHeading(content, [heading], heading, entry)
          : `${content.trimEnd()}\n${entry}\n`;
        await this.app.vault.modify(file, updated);
      }
    } catch (e) {
      console.error("SpinDeck: Daily Note mirror failed:", e);
    }
  }

  async sdResizeCoverBuffer(arrayBuffer, maxDim = 300, quality = 0.82, maxBytes = 50 * 1024) {
    try {
      const blob = new Blob([arrayBuffer]);
      const imgUrl = URL.createObjectURL(blob);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = imgUrl;
        });
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) return { buffer: arrayBuffer, ext: "jpg" };

        const scale = Math.min(1, maxDim / Math.max(w, h));
        let tw = Math.max(1, Math.round(w * scale));
        let th = Math.max(1, Math.round(h * scale));

        const renderBlob = async (cw, ch, q) => {
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          return await new Promise(res => canvas.toBlob(res, "image/jpeg", q));
        };

        let q = quality;
        let outBlob = await renderBlob(tw, th, q);
        while (outBlob && outBlob.size > maxBytes && q > 0.26) {
          q = Math.max(0.25, Number((q - 0.08).toFixed(2)));
          outBlob = await renderBlob(tw, th, q);
        }
        while (outBlob && outBlob.size > maxBytes && Math.max(tw, th) > 180) {
          tw = Math.max(1, Math.round(tw * 0.85));
          th = Math.max(1, Math.round(th * 0.85));
          outBlob = await renderBlob(tw, th, q);
        }
        if (!outBlob) return { buffer: arrayBuffer, ext: "jpg" };
        return { buffer: await outBlob.arrayBuffer(), ext: "jpg" };
      } finally {
        URL.revokeObjectURL(imgUrl);
      }
    } catch (e) {
      return { buffer: arrayBuffer, ext: "jpg" };
    }
  }

  async downloadCoverLocally(url, artist, album, overwrite = false) {
    if (!url) return "";
    try {
      const res = await requestUrl({
        url,
        method: "GET",
        headers: { "User-Agent": "SpinDeckObsidianPlugin/0.2.0 (https://github.com/fjordor-dev/spindeck)" },
        throw: false
      });
      if (!res || res.status >= 400 || !res.arrayBuffer || res.arrayBuffer.byteLength < 500 || res.arrayBuffer.byteLength > 10 * 1024 * 1024) {
        console.warn("SpinDeck: cover download bad response:", res?.status, url);
        return "";
      }
      const { buffer, ext } = await this.sdResizeCoverBuffer(res.arrayBuffer, 300, 0.82);
      const folder = (this.settings.coversFolder || "Attachments/Covers").replace(/^\/+|\/+$/g, "");
      await ensureVaultFolder(this.app, folder);
      const fname = `${sanitizeFilename(artist)} - ${sanitizeFilename(album)}.${ext}`;
      const fullPath = `${folder}/${fname}`;
      const existing = this.app.vault.getAbstractFileByPath(fullPath);
      if (!existing) {
        await this.app.vault.createBinary(fullPath, buffer);
      } else if (overwrite && existing instanceof TFile) {
        await this.app.vault.modifyBinary(existing, buffer);
      }
      return `[[${fname}]]`;
    } catch (e) {
      console.error("SpinDeck: cover download failed:", e);
      return "";
    }
  }

  async setAlbumCoverFromUrl(album, url, overwrite = true) {
    const cleanUrl = String(url || "").trim();
    if (!cleanUrl) return "";
    let coverVal = cleanUrl;
    if (this.settings.saveCoversLocally && /^https?:\/\//i.test(cleanUrl)) {
      const localLink = await this.downloadCoverLocally(cleanUrl, album.artist, album.album, overwrite);
      if (!localLink) return "";
      coverVal = localLink;
    }
    await this.updateAlbumFields(album, { cover: coverVal });
    album.coverRaw = coverVal;
    return coverVal;
  }

  async searchCoverCandidates(query, limit = 6, artist = "", album = "") {
    const q = String(query || "").trim();
    if (!q && !album) return [];
    const results = [];
    const seen = new Set();
    const pushUnique = (item) => {
      if (!item || !item.coverUrl || seen.has(item.coverUrl)) return;
      seen.add(item.coverUrl);
      results.push(item);
    };

    const aLow = (artist || "").trim().toLowerCase();
    const albLow = (album || "").trim().toLowerCase();

    // 1. MusicBrainz release-group -> Cover Art Archive F?RST (b?st p? exakt artist+album & bootlegs)
    try {
      const cleanAlb = (album || "").replace(/"/g, "").trim();
      const cleanArt = (artist || "").replace(/"/g, "").trim();
      const mbTerm = (cleanArt && cleanAlb)
        ? `releasegroup:(${cleanAlb}) AND artist:"${cleanArt}"`
        : q;
      const mbUrl = `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(mbTerm)}&fmt=json&limit=8`;
      const mbRes = await requestUrl({
        url: mbUrl,
        method: "GET",
        headers: { "User-Agent": "SpinDeckObsidianPlugin/0.2.0 (https://github.com/fjordor-dev/spindeck)" },
        throw: false
      });
      const mbData = (mbRes && mbRes.status < 400) ? (mbRes.json || JSON.parse(mbRes.text || "{}")) : {};
      for (const rg of (mbData["release-groups"] || [])) {
        if (results.length >= Math.min(limit, 4)) break;
        if (!rg.id) continue;
        const rArtist = (rg["artist-credit"] || []).map(ac => ac.name || ac.artist?.name || "").join("").trim() || artist || "";
        const rAlbum = rg.title || album || "";
        pushUnique({
          source: "Cover Art Archive",
          artist: rArtist,
          album: rAlbum,
          coverUrl: `https://coverartarchive.org/release-group/${rg.id}/front-250`
        });
      }
    } catch (e) {}

    // 2. iTunes som komplement ? kr?ver artist-match n?r artist ?r k?nd
    try {
      const itTerm = (artist && album) ? `${artist} ${album}` : q;
      const itUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(itTerm)}&entity=album&limit=20`;
      const itRes = await requestUrl({ url: itUrl, method: "GET", throw: false });
      const itData = (itRes && itRes.status < 400) ? (itRes.json || JSON.parse(itRes.text || "{}")) : {};
      const scored = (itData.results || [])
        .filter(r => {
          if (!aLow) return true;
          const ra = (r.artistName || "").toLowerCase();
          return ra.includes(aLow) || aLow.includes(ra);
        })
        .map(r => {
          const rt = (r.collectionName || "").toLowerCase();
          let score = 0;
          if (albLow && rt === albLow) score += 10;
          else if (albLow && rt.includes(albLow)) score += 6;
          if (/tribute|karaoke|string quartet|lullaby|instrumental/i.test(rt)) score -= 8;
          return { r, score };
        })
        .sort((x, y) => y.score - x.score);

      for (const { r } of scored) {
        if (results.length >= limit) break;
        const cover = (r.artworkUrl100 || "").replace(/100x100bb/i, "300x300bb");
        if (!cover) continue;
        pushUnique({
          source: "iTunes",
          artist: r.artistName || "",
          album: r.collectionName || "",
          coverUrl: cover
        });
      }
    } catch (e) {}

    return results.slice(0, limit);
  }

  buildAlbumNoteContent(item, coverVal) {
    const sv = this.settings.metadataSchema === "sv";
    const artistVal = this.settings.linkArtist ? `[[${item.artist}]]` : item.artist;
    const genreList = parseGenres(item.genre);
    const genreYaml = genreList.length
      ? "\n" + genreList.map(g => `  - "${this.settings.linkGenre ? `[[${g}]]` : g}"`).join("\n")
      : ' ""';
    const statusText = item.statusKey ? statusDisplayLabel(item.statusKey, sv ? "sv" : "en") : "";
    const coverClean = stripWiki(coverVal);
    const coverEmbed = coverVal && !/^https?:\/\//i.test(coverVal) ? `![[${coverClean}|250]]\n\n` : (coverVal ? `![cover](${coverVal})\n\n` : "");

    if (sv) {
      return `---
typ: album
album: "${String(item.album || "").replace(/"/g, '\\"')}"
artist: "${String(artistVal || "").replace(/"/g, '\\"')}"
år: ${item.year || "null"}
genre:${genreYaml}
format: "${String(item.format || "").replace(/"/g, '\\"')}"
status: "${statusText}"
betyg: ${item.rating || 0}
spelningar: ${item.spins || 0}
senast_spelad: "${item.lastPlayed || ""}"
spårantal: ${item.tracks || 0}
skivor: ${item.discs || 1}
skivbolag: "${String(item.label || "").replace(/"/g, '\\"')}"
cover: "${String(coverVal || "").replace(/"/g, '\\"')}"
tags:
  - media/musik
---

# 🎵 ${item.album} – ${item.artist}

**Artist:** [[${item.artist}]]  
**År:** ${item.year || "Okänt"} | **Genre:** ${genreList.join(", ") || "Okänd"} | **Format:** ${item.format || "FLAC"}  
**Spår:** ${item.tracks || "?"} | **Skivor:** ${item.discs || 1} | **Skivbolag:** ${item.label || "Okänt"}

${coverEmbed}## 📝 Noteringar
- 
`;
    }

    return `---
type: album
album: "${String(item.album || "").replace(/"/g, '\\"')}"
artist: "${String(artistVal || "").replace(/"/g, '\\"')}"
year: ${item.year || "null"}
genre:${genreYaml}
format: "${String(item.format || "").replace(/"/g, '\\"')}"
status: "${statusText}"
rating: ${item.rating || ""}
spins: ${item.spins || 0}
last_played: "${item.lastPlayed || ""}"
tracks: ${item.tracks || 0}
discs: ${item.discs || 1}
label: "${String(item.label || "").replace(/"/g, '\\"')}"
cover: "${String(coverVal || "").replace(/"/g, '\\"')}"
tags:
  - media/music
---

# 🎵 ${item.album} – ${item.artist}

**Artist:** [[${item.artist}]]  
**Year:** ${item.year || "Unknown"} | **Genre:** ${genreList.join(", ") || "Unknown"} | **Format:** ${item.format || "FLAC"}  
**Tracks:** ${item.tracks || "?"} | **Discs:** ${item.discs || 1} | **Label:** ${item.label || "Unknown"}

${coverEmbed}## 🎧 Listening Log
- 
`;
  }

  getTargetNotePath(item) {
    const baseFolder = (this.settings.albumsFolder || "Albums").replace(/^\/+|\/+$/g, "");
    const safeArtist = sanitizeFilename(item.artist || "Unknown Artist");
    const safeAlbum = sanitizeFilename(item.album || "Untitled Album");
    const tpl = this.settings.filenameTemplate || "{{artist}} - {{album}}";
    const fname = sanitizeFilename(
      tpl
        .replace(/\{\{artist\}\}/gi, safeArtist)
        .replace(/\{\{album\}\}/gi, safeAlbum)
        .replace(/\{\{year\}\}/gi, String(item.year || ""))
    ) || `${safeArtist} - ${safeAlbum}`;

    const folder = item.useArtistSubfolder
      ? (baseFolder ? `${baseFolder}/${safeArtist}` : safeArtist)
      : baseFolder;
    return folder ? `${folder}/${fname}.md` : `${fname}.md`;
  }

  async createAlbumNote(item) {
    let coverVal = item.coverUrl || "";
    if (item.saveCoverLocal && item.coverUrl && /^https?:\/\//i.test(item.coverUrl)) {
      const localLink = await this.downloadCoverLocally(item.coverUrl, item.artist, item.album);
      if (localLink) coverVal = localLink;
    }

    const fullPath = this.getTargetNotePath(item);
    const parentDir = fullPath.includes("/") ? fullPath.slice(0, fullPath.lastIndexOf("/")) : "";
    if (parentDir) await ensureVaultFolder(this.app, parentDir);

    const existing = this.app.vault.getAbstractFileByPath(fullPath);
    if (existing instanceof TFile) {
      new Notice(`Album note already exists: ${existing.basename}`);
      return existing;
    }

    const md = this.buildAlbumNoteContent(item, coverVal);
    const created = await this.app.vault.create(fullPath, md);
    new Notice(`Added "${item.album}" to SpinDeck`);
    return created;
  }

  async searchItunes(query) {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=24`;
    const res = await requestUrl({ url, method: "GET" });
    const data = res.json || JSON.parse(res.text || "{}");
    return (data.results || []).map(r => {
      const cover = (r.artworkUrl100 || "").replace(/100x100bb/i, "300x300bb");
      const year = r.releaseDate ? String(r.releaseDate).slice(0, 4) : "";
      return {
        source: "iTunes",
        album: r.collectionName || "",
        artist: r.artistName || "",
        year,
        genre: r.primaryGenreName || "",
        tracks: r.trackCount || "",
        discs: 1,
        label: (r.copyright || "").replace(/^℗\s*\d{4}\s*/i, "").slice(0, 60),
        coverUrl: cover
      };
    });
  }

  async searchMusicBrainz(query) {
    const url = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&fmt=json&limit=18`;
    const res = await requestUrl({
      url,
      method: "GET",
      headers: { "User-Agent": "SpinDeckObsidianPlugin/0.1.0 (https://github.com/fjordor-dev/spindeck)" }
    });
    const data = res.json || JSON.parse(res.text || "{}");
    const seen = new Set();
    const out = [];
    for (const r of (data.releases || [])) {
      const artist = (r["artist-credit"] || []).map(ac => ac.name || ac.artist?.name || "").join("").trim() || "Unknown Artist";
      const album = r.title || "";
      const key = `${artist.toLowerCase()}|${album.toLowerCase()}`;
      if (!album || seen.has(key)) continue;
      seen.add(key);
      const label = r["label-info"]?.[0]?.label?.name || "";
      const tracks = r["track-count"] || r.media?.reduce((s, m) => s + (m["track-count"] || 0), 0) || "";
      const discs = r.media?.length || 1;
      const year = r.date ? String(r.date).slice(0, 4) : "";
      out.push({
        source: "MusicBrainz",
        album,
        artist,
        year,
        genre: "",
        tracks,
        discs,
        label,
        coverUrl: r.id ? `https://coverartarchive.org/release/${r.id}/front-250` : ""
      });
    }
    return out;
  }
}

class SpinDeckView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.activeTab = "library"; // "library" | "lists" | "find"
    this.viewMode = "grid";     // "grid" | "compact" | "artists"
    this.searchQuery = "";
    this.sortBy = "artist";     // "artist" | "recent" | "rating" | "year-desc" | "year-asc" | "album"
    this.filterPill = "all";    // "all" | "rated" | "unrated" | status keys
    this.selectedFormat = "all";
    this.selectedGenre = "all";
    this.selectedDecade = "all";
    this.selectedArtist = null;
    this.artistLetter = "ALL";
    this.visibleCount = plugin.settings.pageSize || 60;

    this.selectedAlbumPath = null;
    this.selectedListEntry = null; // { listFile, entry }

    this.listFilter = "all";    // "all" | "remaining" | "listened"
    this.listQuery = "";
    this.parsedList = null;

    this.onlineSource = "itunes"; // "itunes" | "musicbrainz"
    this.onlineQuery = "";
    this.onlineResults = [];
    this.onlineLoading = false;
    this.pendingItem = null;

    this._albumsCache = null;
    this._albumsByBase = new Map();
    this._searchDebounce = null;
    this._listSearchDebounce = null;
    this._metaRefreshTimer = null;
    this.resultsHost = null;
    this.listResultsHost = null;
    this.coverPickerOpen = false;
    this.coverPickerLoading = false;
    this.coverPickerResults = [];
    this.coverPickerQuery = "";
    this.coverPickerForPath = null;
    this.bulkFetchingCovers = false;
    this.bulkStopRequested = false;
  }

  getViewType() { return VIEW_TYPE_SPINDECK; }
  getDisplayText() { return "SpinDeck"; }
  getIcon() { return "disc"; }

  _initDeckMobileFix() {
    if (this._deckMobileInit || !this.contentEl) return;
    this._deckMobileInit = true;
    this.contentEl.addClass("deck-mobile-content");
    if (typeof Platform === "undefined" || !Platform.isMobileApp) return;

    const applyBox = () => {
      const root = this.contentEl?.querySelector(".sd-root");
      if (!root) return;
      const ae = document.activeElement;
      const editing = ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && this.contentEl.contains(ae);
      if (editing) {
        const rect = this.contentEl.getBoundingClientRect();
        const padTop = parseFloat(window.getComputedStyle(this.contentEl).paddingTop) || 0;
        const top = Math.max(0, Math.floor(rect.top + padTop));
        const vv = window.visualViewport;
        const vh = vv ? (vv.height + vv.offsetTop) : window.innerHeight;
        const avail = Math.max(200, Math.floor(vh - top));
        root.addClass("deck-kb-open");
        root.style.top = top + "px";
        root.style.height = avail + "px";
      } else {
        root.removeClass("deck-kb-open");
        root.style.top = "";
        root.style.height = "";
      }
    };

    this.contentEl.addEventListener("focusin", (ev) => {
      const el = ev.target;
      if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
      applyBox();
      setTimeout(() => {
        applyBox();
        try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) {}
      }, 260);
    });

    this.contentEl.addEventListener("focusout", () => {
      setTimeout(applyBox, 180);
    });

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", applyBox);
      this.register(() => window.visualViewport?.removeEventListener("resize", applyBox));
    }
  }

  ensureAlbumsLoaded(force = false) {
    if (!force && this._albumsCache) return this._albumsCache;
    this._albumsCache = this.plugin.getAlbums();
    this._albumsByBase = new Map();
    for (const a of this._albumsCache) {
      this._albumsByBase.set(a.basename.toLowerCase(), a);
    }
    return this._albumsCache;
  }

  invalidateCache(rerender = false) {
    this._albumsCache = null;
    this.parsedList = null;
    if (rerender && this.containerEl?.isConnected && !this.contentEl?.contains(document.activeElement)) {
      this.render();
    }
  }

  async onOpen() {
    this._initDeckMobileFix();
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      const folder = (this.plugin.settings.albumsFolder || "").replace(/^\/+|\/+$/g, "");
      const isRelevant = !folder || file.path.startsWith(folder + "/") || file.path === this.plugin.settings.selectedListPath;
      if (!isRelevant) return;
      this._albumsCache = null;
      this.parsedList = null;
      if (this._metaRefreshTimer) clearTimeout(this._metaRefreshTimer);
      this._metaRefreshTimer = setTimeout(() => {
        if (!this.containerEl?.isConnected) return;
        const ae = document.activeElement;
        if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && this.contentEl?.contains(ae)) return;
        if (this.activeTab === "library" || this.activeTab === "lists") this.render();
      }, 450);
    }));
    await this.render();
  }

  async onClose() {
    if (this._searchDebounce) clearTimeout(this._searchDebounce);
    if (this._listSearchDebounce) clearTimeout(this._listSearchDebounce);
    if (this._metaRefreshTimer) clearTimeout(this._metaRefreshTimer);
  }

  async render() {
    const container = this.contentEl;
    container.empty();
    const root = container.createDiv({ cls: "sd-root" });

    // Top bar
    const topbar = root.createDiv({ cls: "sd-topbar" });
    topbar.createDiv({ cls: "sd-brand", text: "💿 SpinDeck" });
    const tabs = topbar.createDiv({ cls: "sd-tabs" });

    const tabDefs = [
      { id: "library", label: "Library" },
      { id: "lists", label: "Lists & Challenges" },
      { id: "find", label: "Find Album" }
    ];
    for (const td of tabDefs) {
      const btn = tabs.createEl("button", {
        cls: `sd-tab ${this.activeTab === td.id ? "active" : ""}`,
        text: td.label
      });
      btn.onclick = () => {
        this.activeTab = td.id;
        this.pendingItem = null;
        this.selectedListEntry = null;
        this.render();
      };
    }

    const workspace = root.createDiv({ cls: "sd-workspace" });
    const main = workspace.createDiv({ cls: "sd-main" });

    if (this.activeTab === "library") {
      this.renderLibrary(main);
      const albums = this.ensureAlbumsLoaded();
      const sel = this.selectedAlbumPath ? albums.find(a => a.path === this.selectedAlbumPath) : null;
      if (sel) this.renderAlbumSidebar(workspace, sel, null);
    } else if (this.activeTab === "lists") {
      await this.renderListsTab(main);
      if (this.selectedListEntry) {
        const { listFile, entry } = this.selectedListEntry;
        this.renderAlbumSidebar(workspace, entry.matchedAlbum || null, { listFile, entry });
      }
    } else if (this.activeTab === "find") {
      if (this.pendingItem) this.renderPreviewPanel(main);
      else this.renderFindTab(main);
    }
  }

  getFilteredAlbums() {
    const albums = this.ensureAlbumsLoaded();
    const q = this.searchQuery.trim().toLowerCase();

    const filtered = albums.filter(a => {
      if (this.selectedArtist && a.artist.toLowerCase() !== this.selectedArtist.toLowerCase()) return false;
      if (this.filterPill === "favorites" && !a.favorite) return false;
      if (this.filterPill === "rated" && !(a.rating && a.rating > 0)) return false;
      if (this.filterPill === "unrated" && (a.rating && a.rating > 0)) return false;
      if (this.filterPill !== "all" && this.filterPill !== "favorites" && this.filterPill !== "rated" && this.filterPill !== "unrated") {
        if (a.statusKey !== this.filterPill) return false;
      }
      if (this.selectedFormat !== "all" && a.format.toLowerCase() !== this.selectedFormat.toLowerCase()) return false;
      if (this.selectedGenre !== "all" && !a.genres.some(g => g.toLowerCase() === this.selectedGenre.toLowerCase())) return false;
      if (this.selectedDecade !== "all" && a.decade !== this.selectedDecade) return false;
      if (q) {
        const hay = `${a.artist} ${a.album} ${a.year || ""} ${a.genres.join(" ")} ${a.label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (this.sortBy === "recent") return (b.mtime || 0) - (a.mtime || 0);
      if (this.sortBy === "rating") return (b.rating || 0) - (a.rating || 0) || a.artist.localeCompare(b.artist);
      if (this.sortBy === "year-desc") return (b.year || 0) - (a.year || 0) || a.artist.localeCompare(b.artist);
      if (this.sortBy === "year-asc") return (a.year || 9999) - (b.year || 9999) || a.artist.localeCompare(b.artist);
      if (this.sortBy === "album") return a.album.localeCompare(b.album);
      return a.artist.localeCompare(b.artist) || (a.year || 0) - (b.year || 0) || a.album.localeCompare(b.album);
    });

    return filtered;
  }

  renderLibrary(main) {
    const albums = this.ensureAlbumsLoaded();
    const scale = this.plugin.settings.ratingScale || 6;

    const header = main.createDiv({ cls: "sd-header-row" });
    header.createEl("h2", { text: "Library" });
    const actions = header.createDiv({ cls: "sd-header-actions" });

    const randomBtn = actions.createEl("button", { cls: "sd-btn", text: "🎲 Pick random" });
    randomBtn.onclick = () => {
      const pool = this.getFilteredAlbums();
      if (!pool.length) {
        new Notice("No albums match your current filters.");
        return;
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      this.selectedAlbumPath = pick.path;
      new Notice(`🎲 ${pick.artist} – ${pick.album}`);
      this.render();
    };

    const missingCovers = albums.filter(a => !this.plugin.resolveCoverSrc(a.coverRaw, a.path));
    if (this.plugin.settings.onlineSearchEnabled !== false && (missingCovers.length > 0 || this.bulkFetchingCovers)) {
      const bulkBtn = actions.createEl("button", {
        cls: `sd-btn ${this.bulkFetchingCovers ? "sd-btn-active" : ""}`,
        text: this.bulkFetchingCovers
          ? "⏹ Stop cover fetch"
          : `🖼️ Fetch missing covers (${missingCovers.length})`
      });
      bulkBtn.onclick = () => {
        if (this.bulkFetchingCovers) {
          this.bulkStopRequested = true;
          new Notice("Stopping cover fetch after current album...");
        } else {
          this.runBulkFetchCovers(missingCovers);
        }
      };
    }

    const addBtn = actions.createEl("button", { cls: "sd-btn sd-btn-accent", text: "+ Add album" });
    addBtn.onclick = () => {
      this.activeTab = "find";
      this.pendingItem = null;
      this.render();
    };

    // Yearly goal & collection summary
    const ratedCount = albums.filter(a => a.rating && a.rating > 0).length;
    const uniqueArtists = new Set(albums.map(a => a.artist.toLowerCase())).size;
    const thisYear = String(new Date().getFullYear());
    const listenedThisYear = albums.filter(a => a.lastPlayed && a.lastPlayed.startsWith(thisYear)).length;
    const goal = Number(this.plugin.settings.annualGoal || 0);

    const goalCard = main.createDiv({ cls: "sd-goal-card" });
    const goalTop = goalCard.createDiv({ cls: "sd-goal-top" });
    if (goal > 0) {
      const pct = Math.min(100, Math.round((listenedThisYear / goal) * 100));
      goalTop.createSpan({ text: `🎯 ${thisYear} Listening Goal: ${listenedThisYear} / ${goal} albums (${pct}%)` });
      goalTop.createSpan({ cls: "sd-goal-stats", text: `💿 ${albums.length} albums • 🎤 ${uniqueArtists} artists • ★ ${ratedCount} rated` });
      const track = goalCard.createDiv({ cls: "sd-goal-track" });
      track.createDiv({ cls: "sd-goal-fill" }).style.width = `${pct}%`;
    } else {
      goalTop.createSpan({ text: `💿 ${albums.length} albums • 🎤 ${uniqueArtists} artists • ★ ${ratedCount} rated (scale 1–${scale})` });
    }

    // Controls row
    const controls = main.createDiv({ cls: "sd-controls-row" });
    const searchInput = controls.createEl("input", {
      cls: "sd-search",
      attr: { type: "text", placeholder: "Search artist, album, year, genre, or label...", value: this.searchQuery }
    });
    searchInput.oninput = (e) => {
      this.searchQuery = e.target.value;
      this.visibleCount = this.plugin.settings.pageSize || 60;
      if (this._searchDebounce) clearTimeout(this._searchDebounce);
      this._searchDebounce = setTimeout(() => this.renderLibraryResults(), 160);
    };

    const sortSel = controls.createEl("select", { cls: "sd-select" });
    const sorts = [
      ["artist", "Sort: Artist A–Z"],
      ["recent", "Sort: Recently changed"],
      ["rating", "Sort: Highest rated"],
      ["year-desc", "Sort: Newest year"],
      ["year-asc", "Sort: Oldest year"],
      ["album", "Sort: Album A–Z"]
    ];
    for (const [val, lbl] of sorts) {
      const opt = sortSel.createEl("option", { value: val, text: lbl });
      if (this.sortBy === val) opt.selected = true;
    }
    sortSel.onchange = (e) => { this.sortBy = e.target.value; this.renderLibraryResults(); };

    // View mode buttons
    const viewDefs = [
      ["grid", "▦ Grid"],
      ["compact", "☰ List"],
      ["artists", "🎤 Artists"]
    ];
    for (const [mKey, mLbl] of viewDefs) {
      const b = controls.createEl("button", {
        cls: `sd-btn ${this.viewMode === mKey ? "sd-btn-active" : ""}`,
        text: mLbl
      });
      b.onclick = () => {
        this.viewMode = mKey;
        if (mKey !== "artists") this.selectedArtist = null;
        this.visibleCount = this.plugin.settings.pageSize || 60;
        this.render();
      };
    }

    // Filter pills
    const pills = main.createDiv({ cls: "sd-pills" });
    const favCount = albums.filter(a => a.favorite).length;
    const countMap = {
      all: albums.length,
      favorites: favCount,
      rated: ratedCount,
      unrated: albums.length - ratedCount
    };
    for (const s of STATUS_DEFS) countMap[s.key] = albums.filter(a => a.statusKey === s.key).length;

    const pillDefs = [
      ["all", `All ${countMap.all}`],
      ["favorites", `❤️ Favorites ${countMap.favorites}`],
      ["rated", `★ Rated ${countMap.rated}`],
      ["unrated", `Unrated ${countMap.unrated}`],
      ...STATUS_DEFS.map(s => [s.key, `${s.en} ${countMap[s.key]}`])
    ];
    for (const [pKey, pLbl] of pillDefs) {
      const pill = pills.createEl("button", {
        cls: `sd-pill ${this.filterPill === pKey ? "active" : ""}`,
        text: pLbl
      });
      pill.onclick = () => {
        this.filterPill = pKey;
        this.visibleCount = this.plugin.settings.pageSize || 60;
        this.render();
      };
    }

    // Secondary filter dropdowns (Format, Genre, Decade)
    const subControls = main.createDiv({ cls: "sd-controls-row" });

    const formats = Array.from(new Set(albums.map(a => a.format).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const fmtSel = subControls.createEl("select", { cls: "sd-select" });
    fmtSel.createEl("option", { value: "all", text: "All formats" });
    for (const f of formats) {
      const o = fmtSel.createEl("option", { value: f, text: f });
      if (this.selectedFormat === f) o.selected = true;
    }
    fmtSel.onchange = (e) => { this.selectedFormat = e.target.value; this.visibleCount = this.plugin.settings.pageSize || 60; this.renderLibraryResults(); };

    const genres = Array.from(new Set(albums.flatMap(a => a.genres))).sort((a, b) => a.localeCompare(b));
    const genSel = subControls.createEl("select", { cls: "sd-select" });
    genSel.createEl("option", { value: "all", text: "All genres" });
    for (const g of genres) {
      const o = genSel.createEl("option", { value: g, text: g });
      if (this.selectedGenre === g) o.selected = true;
    }
    genSel.onchange = (e) => { this.selectedGenre = e.target.value; this.visibleCount = this.plugin.settings.pageSize || 60; this.renderLibraryResults(); };

    const decades = Array.from(new Set(albums.map(a => a.decade).filter(Boolean))).sort((a, b) => b.localeCompare(a));
    const decSel = subControls.createEl("select", { cls: "sd-select" });
    decSel.createEl("option", { value: "all", text: "All decades" });
    for (const d of decades) {
      const o = decSel.createEl("option", { value: d, text: d });
      if (this.selectedDecade === d) o.selected = true;
    }
    decSel.onchange = (e) => { this.selectedDecade = e.target.value; this.visibleCount = this.plugin.settings.pageSize || 60; this.render(); };

    const hasActiveFilters = Boolean(
      this.searchQuery.trim() ||
      this.filterPill !== "all" ||
      this.selectedFormat !== "all" ||
      this.selectedGenre !== "all" ||
      this.selectedDecade !== "all" ||
      this.selectedArtist ||
      this.artistLetter !== "ALL"
    );
    if (hasActiveFilters) {
      const resetBtn = subControls.createEl("button", { cls: "sd-btn", text: "↺ Reset filters" });
      resetBtn.onclick = () => {
        this.searchQuery = "";
        this.filterPill = "all";
        this.selectedFormat = "all";
        this.selectedGenre = "all";
        this.selectedDecade = "all";
        this.selectedArtist = null;
        this.artistLetter = "ALL";
        this.visibleCount = this.plugin.settings.pageSize || 60;
        this.render();
      };
    }

    // Dedicated results host (updating this NEVER destroys the search input!)
    this.resultsHost = main.createDiv();
    this.renderLibraryResults();
  }

  renderLibraryResults() {
    const host = this.resultsHost;
    if (!host) return;
    host.empty();

    const filtered = this.getFilteredAlbums();
    const scale = this.plugin.settings.ratingScale || 6;

    if (this.viewMode === "artists" && !this.selectedArtist) {
      this.renderArtistsDirectory(host, filtered);
      return;
    }

    if (this.selectedArtist) {
      const bar = host.createDiv({ cls: "sd-result-summary" });
      const backBtn = bar.createEl("button", { cls: "sd-btn", text: "← All Artists" });
      backBtn.onclick = () => { this.selectedArtist = null; this.renderLibraryResults(); };
      bar.createSpan({ text: `${this.selectedArtist} — ${filtered.length} album${filtered.length === 1 ? "" : "s"}` });
    } else {
      const summary = host.createDiv({ cls: "sd-result-summary" });
      const showing = Math.min(filtered.length, this.visibleCount);
      summary.createSpan({ text: `Showing ${showing} of ${filtered.length} albums` });
    }

    if (!filtered.length) {
      host.createDiv({ cls: "sd-goal-stats", text: "No albums match your current filters." });
      return;
    }

    const slice = filtered.slice(0, this.visibleCount);

    if (this.viewMode === "compact") {
      const list = host.createDiv({ cls: "sd-compact-list" });
      for (const a of slice) {
        const row = list.createDiv({ cls: `sd-compact-row ${this.selectedAlbumPath === a.path ? "selected" : ""}` });
        const left = row.createDiv({ attr: { style: "display:flex;align-items:center;gap:10px;min-width:0;flex:1;" } });
        const thumb = left.createDiv({ cls: "sd-compact-thumb" });
        const src = this.plugin.resolveCoverSrc(a.coverRaw, a.path);
        if (src) thumb.createEl("img", { attr: { src, loading: "lazy", decoding: "async" } });
        else thumb.setText("💿");

        const info = left.createDiv({ attr: { style: "min-width:0;flex:1;" } });
        info.createDiv({ cls: "sd-list-title", text: `${a.artist} — ${a.album}` });
        info.createDiv({ cls: "sd-artist-meta", text: [a.year, a.genres[0], a.format].filter(Boolean).join(" • ") });

        const right = row.createDiv({ cls: "sd-list-right" });
        if (a.favorite) right.createSpan({ text: "❤️" });
        if (a.rating) right.createSpan({ text: `★ ${formatRating(a.rating, scale)}` });
        if (a.spins > 0) right.createSpan({ cls: "sd-artist-meta", text: `${a.spins} spins` });

        row.onclick = () => { this.selectedAlbumPath = a.path; this.render(); };
      }
    } else {
      const grid = host.createDiv({ cls: "sd-grid" });
      for (const a of slice) {
        const card = grid.createDiv({ cls: `sd-card ${this.selectedAlbumPath === a.path ? "selected" : ""}` });
        const cov = card.createDiv({ cls: "sd-cover" });
        const src = this.plugin.resolveCoverSrc(a.coverRaw, a.path);
        if (src) {
          cov.createEl("img", { attr: { src, loading: "lazy", decoding: "async", alt: a.album } });
        } else {
          cov.createDiv({ cls: "sd-cover-placeholder", text: `💿\n${a.album}` });
        }
        if (a.format) cov.createSpan({ cls: "sd-badge-top", text: a.format });
        if (a.favorite) cov.createSpan({ cls: "sd-badge-fav", text: "❤️" });
        if (a.rating) cov.createSpan({ cls: "sd-badge-rating", text: `★ ${formatRating(a.rating, scale)}` });

        card.createDiv({ cls: "sd-card-title", text: a.album });
        card.createDiv({ cls: "sd-card-sub", text: a.artist });
        const meta = card.createDiv({ cls: "sd-card-meta" });
        meta.createSpan({ text: [a.year, a.genres[0]].filter(Boolean).join(" • ") || "—" });
        if (a.spins > 0) meta.createSpan({ text: `${a.spins}x` });

        card.onclick = () => { this.selectedAlbumPath = a.path; this.render(); };
      }
    }

    if (filtered.length > this.visibleCount) {
      const step = this.plugin.settings.pageSize || 60;
      const moreBtn = host.createEl("button", {
        cls: "sd-btn sd-load-more",
        text: `Load ${Math.min(step, filtered.length - this.visibleCount)} more (${filtered.length - this.visibleCount} remaining)`
      });
      moreBtn.onclick = () => {
        this.visibleCount += step;
        this.renderLibraryResults();
      };
    }
  }

  renderArtistsDirectory(host, filtered) {
    const byArtist = new Map();
    for (const a of filtered) {
      const key = a.artist.toLowerCase();
      if (!byArtist.has(key)) {
        byArtist.set(key, { name: a.artist, albums: [], coverRaw: a.coverRaw, coverPath: a.path, rated: 0 });
      }
      const g = byArtist.get(key);
      g.albums.push(a);
      if (!g.coverRaw && a.coverRaw) { g.coverRaw = a.coverRaw; g.coverPath = a.path; }
      if (a.rating && a.rating > 0) g.rated++;
    }

    let artists = Array.from(byArtist.values()).sort((a, b) => a.name.localeCompare(b.name));

    // A-Z jump bar
    const letters = ["ALL", "#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZÅÄÖ".split("")];
    const az = host.createDiv({ cls: "sd-az-bar" });
    for (const l of letters) {
      const btn = az.createEl("button", {
        cls: `sd-az-btn ${this.artistLetter === l ? "active" : ""}`,
        text: l
      });
      btn.onclick = () => { this.artistLetter = l; this.renderLibraryResults(); };
    }

    if (this.artistLetter !== "ALL") {
      artists = artists.filter(ar => {
        const ch = (ar.name[0] || "").toUpperCase();
        if (this.artistLetter === "#") return !/[A-ZÅÄÖ]/.test(ch);
        return ch === this.artistLetter;
      });
    }

    host.createDiv({ cls: "sd-result-summary", text: `${artists.length} artists` });

    const grid = host.createDiv({ cls: "sd-artist-grid" });
    for (const ar of artists.slice(0, 200)) {
      const card = grid.createDiv({ cls: "sd-artist-card" });
      const thumb = card.createDiv({ cls: "sd-artist-thumb" });
      const src = this.plugin.resolveCoverSrc(ar.coverRaw, ar.coverPath);
      if (src) thumb.createEl("img", { attr: { src, loading: "lazy", decoding: "async" } });
      else thumb.setText("🎤");

      const info = card.createDiv({ cls: "sd-artist-info" });
      info.createDiv({ cls: "sd-artist-name", text: ar.name });
      info.createDiv({
        cls: "sd-artist-meta",
        text: `${ar.albums.length} album${ar.albums.length === 1 ? "" : "s"}${ar.rated ? ` • ★ ${ar.rated} rated` : ""}`
      });

      card.onclick = () => {
        this.selectedArtist = ar.name;
        this.sortBy = "year-asc";
        this.renderLibraryResults();
      };
    }
  }

  async renderListsTab(main) {
    this.ensureAlbumsLoaded();
    const listNotes = this.plugin.getListNotes();

    const header = main.createDiv({ cls: "sd-header-row" });
    header.createEl("h2", { text: "Lists & Challenges" });

    if (!listNotes.length) {
      const box = main.createDiv({ cls: "sd-goal-card" });
      box.createDiv({ text: "No music list notes found yet." });
      box.createDiv({
        cls: "sd-goal-stats",
        text: "Create any Markdown note tagged #musik or with frontmatter medie_kategori: musik containing numbered albums and [[Album]] wikilinks (like VH1 Top 100 or 1001 Albums)."
      });
      return;
    }

    let currentFile = listNotes.find(f => f.path === this.plugin.settings.selectedListPath) || listNotes[0];
    if (currentFile.path !== this.plugin.settings.selectedListPath) {
      this.plugin.settings.selectedListPath = currentFile.path;
      await this.plugin.saveData(this.plugin.settings);
    }

    if (!this.parsedList || this.parsedList.file.path !== currentFile.path) {
      this.parsedList = await this.plugin.parseListFile(currentFile, this._albumsByBase);
    }

    const { entries } = this.parsedList;
    const scale = this.plugin.settings.ratingScale || 6;
    const listenedEntries = entries.filter(e => e.listened);
    const ratedEntries = entries.filter(e => e.effectiveRating && e.effectiveRating > 0);
    const avgRating = ratedEntries.length
      ? (ratedEntries.reduce((s, e) => s + e.effectiveRating, 0) / ratedEntries.length).toFixed(2)
      : "—";
    const pct = entries.length ? Math.round((listenedEntries.length / entries.length) * 100) : 0;

    // Header actions: selector, direction, sync
    const actions = header.createDiv({ cls: "sd-header-actions" });
    const listSel = actions.createEl("select", { cls: "sd-select" });
    for (const f of listNotes) {
      const o = listSel.createEl("option", { value: f.path, text: f.basename });
      if (f.path === currentFile.path) o.selected = true;
    }
    listSel.onchange = async (e) => {
      this.plugin.settings.selectedListPath = e.target.value;
      await this.plugin.saveData(this.plugin.settings);
      this.parsedList = null;
      this.selectedListEntry = null;
      this.render();
    };

    const dir = this.plugin.settings.listsDirection || "bottom-up";
    const dirBtn = actions.createEl("button", {
      cls: "sd-btn",
      text: dir === "bottom-up" ? "⬆ #100 → #1" : "⬇ #1 → #100"
    });
    dirBtn.onclick = async () => {
      this.plugin.settings.listsDirection = dir === "bottom-up" ? "top-down" : "bottom-up";
      await this.plugin.saveData(this.plugin.settings);
      this.render();
    };

    const syncBtn = actions.createEl("button", { cls: "sd-btn", text: "🔄 Sync list → Albums" });
    syncBtn.title = "Copy ratings, dates, and comments from this list into linked album notes";
    syncBtn.onclick = async () => {
      let synced = 0;
      for (const e of listenedEntries) {
        if (!e.matchedAlbum) continue;
        const needsRating = e.rating && !e.matchedAlbum.rating;
        const needsDate = e.dateStr && !e.matchedAlbum.lastPlayed;
        const hasComment = Boolean(e.comment && e.comment.trim());
        if (needsRating || needsDate || hasComment) {
          await this.plugin.appendListeningLog(e.matchedAlbum, {
            rating: e.rating || e.matchedAlbum.rating,
            dateStr: e.dateStr || e.matchedAlbum.lastPlayed || todayIso(),
            comment: e.comment,
            incrementSpin: !e.matchedAlbum.spins
          });
          synced++;
        }
      }
      this.invalidateCache(false);
      new Notice(`Synced ${synced} album note${synced === 1 ? "" : "s"} from ${currentFile.basename}!`);
      this.render();
    };

    const openListBtn = actions.createEl("button", { cls: "sd-btn", text: "📄 Open list" });
    openListBtn.onclick = () => this.app.workspace.getLeaf(false).openFile(currentFile);

    // Progress card
    const progCard = main.createDiv({ cls: "sd-goal-card" });
    const progTop = progCard.createDiv({ cls: "sd-goal-top" });
    progTop.createSpan({ text: `🏆 ${currentFile.basename}: ${listenedEntries.length} / ${entries.length} listened (${pct}%)` });
    progTop.createSpan({ cls: "sd-goal-stats", text: `★ Avg: ${avgRating} / ${scale} • ${entries.length - listenedEntries.length} remaining` });
    const track = progCard.createDiv({ cls: "sd-goal-track" });
    track.createDiv({ cls: "sd-goal-fill" }).style.width = `${pct}%`;

    // "Up Next" spotlight card
    const ordered = dir === "bottom-up" ? [...entries].reverse() : [...entries];
    const upNext = ordered.find(e => !e.listened);
    if (upNext) {
      const card = main.createDiv({ cls: "sd-upnext-card" });
      const cov = card.createDiv({ cls: "sd-upnext-cover" });
      const src = upNext.matchedAlbum ? this.plugin.resolveCoverSrc(upNext.matchedAlbum.coverRaw, upNext.matchedAlbum.path) : "";
      if (src) cov.createEl("img", { attr: { src } });
      else cov.setText("💿");

      const body = card.createDiv({ cls: "sd-upnext-body" });
      body.createDiv({ cls: "sd-upnext-label", text: `Up Next • #${upNext.rank}` });
      body.createDiv({ cls: "sd-upnext-title", text: upNext.headerText });
      if (upNext.matchedAlbum) {
        body.createDiv({
          cls: "sd-goal-stats",
          text: [upNext.matchedAlbum.format, upNext.matchedAlbum.genres[0], upNext.matchedAlbum.tracks ? `${upNext.matchedAlbum.tracks} tracks` : ""].filter(Boolean).join(" • ")
        });
      }

      const btnCol = card.createDiv({ cls: "sd-header-actions" });
      const rateBtn = btnCol.createEl("button", { cls: "sd-btn sd-btn-accent", text: "🎧 Rate & Log" });
      rateBtn.onclick = () => {
        this.selectedListEntry = { listFile: currentFile, entry: upNext };
        this.render();
      };
    }

    // Filter pills & search
    const pills = main.createDiv({ cls: "sd-pills" });
    const lPills = [
      ["all", `All ${entries.length}`],
      ["remaining", `Remaining ${entries.length - listenedEntries.length}`],
      ["listened", `Listened ${listenedEntries.length}`]
    ];
    for (const [k, lbl] of lPills) {
      const p = pills.createEl("button", {
        cls: `sd-pill ${this.listFilter === k ? "active" : ""}`,
        text: lbl
      });
      p.onclick = () => { this.listFilter = k; this.renderListResults(currentFile, ordered); };
    }

    const controls = main.createDiv({ cls: "sd-controls-row" });
    const search = controls.createEl("input", {
      cls: "sd-search",
      attr: { type: "text", placeholder: "Filter list by artist, album, rank, or comment...", value: this.listQuery }
    });
    search.oninput = (e) => {
      this.listQuery = e.target.value;
      if (this._listSearchDebounce) clearTimeout(this._listSearchDebounce);
      this._listSearchDebounce = setTimeout(() => this.renderListResults(currentFile, ordered), 150);
    };

    this.listResultsHost = main.createDiv();
    this.renderListResults(currentFile, ordered);
  }

  renderListResults(currentFile, ordered) {
    const host = this.listResultsHost;
    if (!host) return;
    host.empty();
    const scale = this.plugin.settings.ratingScale || 6;
    const q = this.listQuery.trim().toLowerCase();

    const visible = ordered.filter(e => {
      if (this.listFilter === "remaining" && e.listened) return false;
      if (this.listFilter === "listened" && !e.listened) return false;
      if (q) {
        const hay = `${e.rank} ${e.headerText} ${e.comment} ${e.dateStr}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const list = host.createDiv({ cls: "sd-compact-list" });
    for (const e of visible) {
      const isSelected = this.selectedListEntry?.entry?.seqIndex === e.seqIndex;
      const row = list.createDiv({
        cls: `sd-list-row ${e.listened ? "listened" : ""} ${isSelected ? "selected" : ""}`
      });

      row.createDiv({ cls: "sd-rank-badge", text: `#${e.rank}` });

      const thumb = row.createDiv({ cls: "sd-list-thumb" });
      const src = e.matchedAlbum ? this.plugin.resolveCoverSrc(e.matchedAlbum.coverRaw, e.matchedAlbum.path) : "";
      if (src) thumb.createEl("img", { attr: { src, loading: "lazy", decoding: "async" } });
      else thumb.setText("💿");

      const info = row.createDiv({ cls: "sd-list-info" });
      info.createDiv({ cls: "sd-list-title", text: e.headerText });
      if (e.comment) {
        info.createDiv({ cls: "sd-list-comment", text: e.comment });
      } else if (e.matchedAlbum) {
        info.createDiv({ cls: "sd-artist-meta", text: [e.matchedAlbum.format, e.matchedAlbum.genres[0]].filter(Boolean).join(" • ") || "In vault" });
      } else {
        info.createDiv({ cls: "sd-artist-meta", text: "Not yet in vault" });
      }

      const right = row.createDiv({ cls: "sd-list-right" });
      if (e.effectiveRating) right.createSpan({ text: `★ ${formatRating(e.effectiveRating, scale)}` });
      if (e.dateStr) right.createSpan({ cls: "sd-artist-meta", text: e.dateStr });
      else if (!e.listened) right.createSpan({ cls: "sd-artist-meta", text: "Queued" });

      row.onclick = () => {
        this.selectedListEntry = { listFile: currentFile, entry: e };
        this.render();
      };
    }
  }

  async runSidebarCoverSearch(artist = '', album = '') {
    const q = (this.coverPickerQuery || "").trim();
    if (!q) return;
    this.coverPickerLoading = true;
    this.render();
    try {
      const useExact = artist && album && q.toLowerCase() === `${artist} ${album}`.trim().toLowerCase(); this.coverPickerResults = await this.plugin.searchCoverCandidates(q, 6, useExact ? artist : '', useExact ? album : '');
    } catch (e) {
      console.error("SpinDeck cover search failed:", e);
      this.coverPickerResults = [];
    }
    this.coverPickerLoading = false;
    this.render();
  }

  async runBulkFetchCovers(targets) {
    if (!targets.length || this.bulkFetchingCovers) return;
    this.bulkFetchingCovers = true;
    this.bulkStopRequested = false;
    this.render();

    new Notice(`Fetching covers for ${targets.length} album${targets.length === 1 ? "" : "s"}...`);
    let updated = 0;
    let skipped = 0;

    for (let i = 0; i < targets.length; i++) {
      if (this.bulkStopRequested || !this.containerEl?.isConnected) break;
      const a = targets[i];
      try {
        const query = `${a.artist} ${a.album}`.trim();
        const candidates = await this.plugin.searchCoverCandidates(query, 4, a.artist, a.album);
        const aLow = a.album.toLowerCase();
        const best = candidates.find(c => (c.album || "").toLowerCase().includes(aLow)) || candidates[0];
        if (best && best.coverUrl) {
          const saved = await this.plugin.setAlbumCoverFromUrl(a, best.coverUrl, false);
          if (saved) updated++;
          else skipped++;
        } else {
          skipped++;
        }
      } catch (e) {
        skipped++;
      }

      if ((i + 1) % 5 === 0) {
        new Notice(`Cover fetch: ${i + 1}/${targets.length} checked (${updated} saved)`);
      }
      await new Promise(r => setTimeout(r, 350));
    }

    this.bulkFetchingCovers = false;
    const stopped = this.bulkStopRequested;
    this.bulkStopRequested = false;
    this.invalidateCache(false);
    this.render();
    new Notice(`${stopped ? "Stopped. " : ""}Saved ${updated} cover${updated === 1 ? "" : "s"} (${skipped} not found).`);
  }

  renderAlbumSidebar(workspace, album, listCtx) {
    if (album && this.coverPickerForPath !== album.path) {
      this.coverPickerForPath = album.path;
      this.coverPickerOpen = false;
      this.coverPickerResults = [];
      this.coverPickerQuery = `${album.artist} ${album.album}`.trim();
    }
    const side = workspace.createDiv({ cls: "sd-sidebar" });
    const scale = this.plugin.settings.ratingScale || 6;

    const closeBtn = side.createEl("button", { cls: "sd-btn", text: "✕ Close details" });
    closeBtn.onclick = () => {
      this.selectedAlbumPath = null;
      this.selectedListEntry = null;
      this.render();
    };

    const top = side.createDiv({ cls: "sd-side-top" });
    const cov = top.createDiv({ cls: "sd-side-cover" });
    const covSrc = album ? this.plugin.resolveCoverSrc(album.coverRaw, album.path) : "";
    if (covSrc) cov.createEl("img", { attr: { src: covSrc } });
    else cov.setText("💿");

    const info = top.createDiv({ cls: "sd-side-info" });
    const titleText = album ? album.album : (listCtx?.entry?.headerText || "Album");
    const artistText = album ? album.artist : (listCtx ? `#${listCtx.entry.rank} in ${listCtx.listFile.basename}` : "");
    info.createEl("h3", { text: titleText });
    info.createEl("p", { text: artistText });

    const sideActions = info.createDiv({ cls: "sd-side-actions" });
    if (album) {
      const openBtn = sideActions.createEl("button", { cls: "sd-btn", text: "📄 Open note" });
      openBtn.onclick = () => this.app.workspace.getLeaf(false).openFile(album.file);

      const favBtn = sideActions.createEl("button", {
        cls: `sd-btn ${album.favorite ? "sd-btn-active" : ""}`,
        text: album.favorite ? "❤️ Favorite" : "🤍 Favorite"
      });
      favBtn.onclick = async () => {
        const nextFav = !album.favorite;
        await this.plugin.updateAlbumFields(album, { favorite: nextFav });
        album.favorite = nextFav;
        this.invalidateCache(false);
        new Notice(nextFav ? `Added "${album.album}" to Favorites` : `Removed "${album.album}" from Favorites`);
        this.render();
      };

      const spinBtn = sideActions.createEl("button", { cls: "sd-btn", text: `+1 Spin (${album.spins || 0})` });
      spinBtn.onclick = async () => {
        const nextSpins = (album.spins || 0) + 1;
        await this.plugin.updateAlbumFields(album, { spins: nextSpins, lastPlayed: todayIso(), statusKey: album.statusKey || "listened" });
        this.invalidateCache(false);
        new Notice(`Logged spin #${nextSpins} for ${album.album}`);
        this.render();
      };

      if (this.plugin.settings.onlineSearchEnabled !== false) {
        const covBtn = sideActions.createEl("button", {
          cls: `sd-btn ${this.coverPickerOpen ? "sd-btn-active" : ""}`,
          text: covSrc ? "🖼️ Change cover" : "🖼️ Fetch cover"
        });
        covBtn.onclick = async () => {
          this.coverPickerOpen = !this.coverPickerOpen;
          if (this.coverPickerOpen && !this.coverPickerResults.length) {
            this.coverPickerQuery = `${album.artist} ${album.album}`.trim();
            await this.runSidebarCoverSearch(album.artist, album.album);
          } else {
            this.render();
          }
        };
      }
    } else if (listCtx) {
      const createBtn = sideActions.createEl("button", { cls: "sd-btn sd-btn-accent", text: "+ Create album note" });
      createBtn.onclick = () => {
        const rawHead = listCtx.entry.headerText.replace(/\(\d{4}\)\s*$/, "").trim();
        const yearMatch = listCtx.entry.headerText.match(/\((\d{4})\)/);
        const parts = rawHead.split(" - ");
        const artist = parts.length > 1 ? parts[0].trim() : "Unknown Artist";
        const albName = parts.length > 1 ? parts.slice(1).join(" - ").trim() : rawHead;
        this.pendingItem = {
          artist,
          album: albName,
          year: yearMatch ? yearMatch[1] : "",
          genre: "",
          format: this.plugin.settings.defaultFormat || "FLAC",
          tracks: "",
          discs: 1,
          label: "",
          statusKey: "listened",
          rating: listCtx.entry.rating || "",
          lastPlayed: listCtx.entry.dateStr || "",
          coverUrl: "",
          saveCoverLocal: Boolean(this.plugin.settings.saveCoversLocally),
          useArtistSubfolder: Boolean(this.plugin.settings.createArtistSubfolders)
        };
        this.activeTab = "find";
        this.selectedListEntry = null;
        this.render();
      };
    }

    if (album && this.coverPickerOpen) {
      const picker = side.createDiv({ cls: "sd-cover-picker" });
      const searchRow = picker.createDiv({ cls: "sd-cover-picker-row" });
      const qInp = searchRow.createEl("input", {
        attr: { type: "text", placeholder: "Artist & album...", value: this.coverPickerQuery }
      });
      qInp.oninput = (e) => { this.coverPickerQuery = e.target.value; };
      qInp.onkeydown = (e) => { if (e.key === "Enter") this.runSidebarCoverSearch(album.artist, album.album); };
      const qBtn = searchRow.createEl("button", { cls: "sd-btn sd-btn-accent", text: this.coverPickerLoading ? "..." : "Search" });
      qBtn.onclick = () => this.runSidebarCoverSearch(album.artist, album.album);

      if (this.coverPickerLoading) {
        picker.createDiv({ cls: "sd-goal-stats", text: "Searching covers..." });
      } else if (this.coverPickerResults.length) {
        const cGrid = picker.createDiv({ cls: "sd-cover-picker-grid" });
        for (const r of this.coverPickerResults) {
          const choice = cGrid.createDiv({ cls: "sd-cover-choice", attr: { role: "button", tabindex: "0", title: `${r.artist} — ${r.album} (${r.source})` } });
          const img = choice.createEl("img", { attr: { src: r.coverUrl, loading: "lazy" } });
          img.onerror = () => { choice.remove(); };
          choice.createSpan({ text: r.album || r.source });
          choice.onclick = async () => {
            choice.disabled = true;
            const saved = await this.plugin.setAlbumCoverFromUrl(album, r.coverUrl, true);
            if (saved) {
              this.coverPickerOpen = false;
              new Notice(`Updated cover for "${album.album}"`);
              this.invalidateCache(false);
              this.render();
              setTimeout(() => this.invalidateCache(true), 250);
            } else {
              choice.disabled = false;
              new Notice("Could not download that cover. Try another one.");
            }
          };
        }
      } else {
        picker.createDiv({ cls: "sd-goal-stats", text: "No covers found. Try shortening the search query or paste an image URL below." });
      }

      const urlRow = picker.createDiv({ cls: "sd-cover-picker-row" });
      const urlInp = urlRow.createEl("input", { attr: { type: "url", placeholder: "Or paste image URL (https://...)" } });
      const urlBtn = urlRow.createEl("button", { cls: "sd-btn", text: "Use URL" });
      urlBtn.onclick = async () => {
        const u = urlInp.value.trim();
        if (!/^https?:\/\//i.test(u)) {
          new Notice("Please enter a valid http(s) image URL.");
          return;
        }
        urlBtn.disabled = true;
        const saved = await this.plugin.setAlbumCoverFromUrl(album, u, true);
        if (saved) {
          this.coverPickerOpen = false;
          new Notice(`Updated cover for "${album.album}"`);
          this.invalidateCache(false);
          this.render();
          setTimeout(() => this.invalidateCache(true), 250);
        } else {
          urlBtn.disabled = false;
          new Notice("Could not download cover from that URL.");
        }
      };
    }

    if (album) {
      const chips = side.createDiv({ cls: "sd-meta-chips" });
      if (album.year) chips.createSpan({ cls: "sd-chip", text: `📅 ${album.year}` });
      if (album.genres.length) chips.createSpan({ cls: "sd-chip", text: `🎸 ${album.genres.join(", ")}` });
      if (album.tracks) chips.createSpan({ cls: "sd-chip", text: `🎵 ${album.tracks} tracks` });
      if (album.label) chips.createSpan({ cls: "sd-chip", text: `🏷️ ${album.label}` });

      const grid = side.createDiv({ cls: "sd-field-grid" });

      // Status
      const stField = grid.createDiv({ cls: "sd-field" });
      stField.createEl("label", { text: "Status" });
      const stSel = stField.createEl("select");
      stSel.createEl("option", { value: "", text: "— None —" });
      for (const s of STATUS_DEFS) {
        const o = stSel.createEl("option", { value: s.key, text: s.en });
        if (album.statusKey === s.key) o.selected = true;
      }
      stSel.onchange = async (e) => {
        await this.plugin.updateAlbumFields(album, { statusKey: e.target.value });
        this.invalidateCache(false);
        new Notice("Updated status");
      };

      // Rating
      const rtField = grid.createDiv({ cls: "sd-field" });
      rtField.createEl("label", { text: `Rating (1–${scale})` });
      const rtInp = rtField.createEl("input", {
        attr: { type: "number", step: "0.5", min: "0", max: String(scale), value: album.rating ?? "" }
      });
      rtInp.onchange = async (e) => {
        const val = parseNumberRating(e.target.value);
        await this.plugin.updateAlbumFields(album, { rating: val });
        this.invalidateCache(false);
        new Notice(val ? `Saved rating ${formatRating(val, scale)}` : "Cleared rating");
      };

      // Format
      const fmtField = grid.createDiv({ cls: "sd-field" });
      fmtField.createEl("label", { text: "Format" });
      const fmtSel = fmtField.createEl("select");
      const allFmts = Array.from(new Set([album.format, ...getFormatList(this.plugin.settings.customFormats)].filter(Boolean)));
      fmtSel.createEl("option", { value: "", text: "—" });
      for (const f of allFmts) {
        const o = fmtSel.createEl("option", { value: f, text: f });
        if (album.format === f) o.selected = true;
      }
      fmtSel.onchange = async (e) => {
        await this.plugin.updateAlbumFields(album, { format: e.target.value });
        this.invalidateCache(false);
      };

      // Last played
      const lpField = grid.createDiv({ cls: "sd-field" });
      lpField.createEl("label", { text: "Last listened" });
      const lpInp = lpField.createEl("input", { attr: { type: "date", value: album.lastPlayed || "" } });
      lpInp.onchange = async (e) => {
        await this.plugin.updateAlbumFields(album, { lastPlayed: e.target.value });
        this.invalidateCache(false);
      };

      // Favorite tracks
      const favField = side.createDiv({ cls: "sd-field" });
      favField.createEl("label", { text: "Favorite tracks" });
      const favInp = favField.createEl("input", {
        attr: { type: "text", placeholder: "e.g. Track 1, Track 4...", value: album.favTracks || "" }
      });
      favInp.onchange = async (e) => {
        await this.plugin.updateAlbumFields(album, { favTracks: e.target.value.trim() });
        this.invalidateCache(false);
      };

      // Complete / Edit metadata (great for bootlegs & incomplete imports)
      const metaDetails = side.createEl("details", { cls: "sd-meta-editor" });
      metaDetails.createEl("summary", { text: "✏️ Complete / Edit metadata" });
      const metaBody = metaDetails.createDiv({ cls: "sd-meta-editor-body" });
      const mGrid = metaBody.createDiv({ cls: "sd-field-grid" });

      const yF = mGrid.createDiv({ cls: "sd-field" });
      yF.createEl("label", { text: "Year" });
      const yInp = yF.createEl("input", { attr: { type: "number", placeholder: "e.g. 1973", value: album.year ?? "" } });

      const gF = mGrid.createDiv({ cls: "sd-field" });
      gF.createEl("label", { text: "Genre(s)" });
      const gInp = gF.createEl("input", { attr: { type: "text", placeholder: "Rock, Live, Bootleg", value: album.genres.join(", ") } });

      const tF = mGrid.createDiv({ cls: "sd-field" });
      tF.createEl("label", { text: "Tracks" });
      const tInp = tF.createEl("input", { attr: { type: "number", placeholder: "e.g. 12", value: album.tracks ?? "" } });

      const dF = mGrid.createDiv({ cls: "sd-field" });
      dF.createEl("label", { text: "Discs" });
      const dInp = dF.createEl("input", { attr: { type: "number", placeholder: "1", value: album.discs ?? "" } });

      const lblF = metaBody.createDiv({ cls: "sd-field" });
      lblF.createEl("label", { text: "Label / Source" });
      const lblInp = lblF.createEl("input", { attr: { type: "text", placeholder: "Record label, Soundboard, Audience...", value: album.label || "" } });

      const mBtns = metaBody.createDiv({ cls: "sd-side-actions" });
      const saveMetaBtn = mBtns.createEl("button", { cls: "sd-btn sd-btn-accent", text: "💾 Save metadata" });
      saveMetaBtn.onclick = async () => {
        await this.plugin.updateAlbumFields(album, {
          year: yInp.value.trim(),
          genres: gInp.value.trim(),
          tracks: tInp.value.trim(),
          discs: dInp.value.trim(),
          label: lblInp.value.trim()
        });
        this.invalidateCache(false);
        new Notice(`Saved metadata for "${album.album}"`);
        this.render();
      };

      if (this.plugin.settings.onlineSearchEnabled !== false) {
        const autoMetaBtn = mBtns.createEl("button", { cls: "sd-btn", text: "✨ Fill missing online" });
        autoMetaBtn.onclick = async () => {
          autoMetaBtn.disabled = true;
          autoMetaBtn.setText("Searching...");
          try {
            const cands = await this.plugin.searchCoverCandidates(`${album.artist} ${album.album}`, 3);
            const aLow = album.album.toLowerCase();
            const best = cands.find(c => (c.album || "").toLowerCase().includes(aLow)) || cands[0];
            if (!best) {
              new Notice("No online match found — fill in fields manually above.");
            } else {
              const patch = {};
              if (!album.year && best.year) patch.year = best.year;
              if (!album.genres.length && best.genre) patch.genres = best.genre;
              if (!album.tracks && best.tracks) patch.tracks = best.tracks;
              if (!album.discs && best.discs) patch.discs = best.discs;
              if (!album.label && best.label) patch.label = best.label;
              if (Object.keys(patch).length) {
                await this.plugin.updateAlbumFields(album, patch);
                this.invalidateCache(false);
                new Notice(`Filled ${Object.keys(patch).length} missing field(s) for "${album.album}"`);
                this.render();
                return;
              } else {
                new Notice("No empty metadata fields to fill.");
              }
            }
          } catch (e) {
            new Notice("Online lookup failed.");
          }
          autoMetaBtn.disabled = false;
          autoMetaBtn.setText("✨ Fill missing online");
        };
      }
    }

    // Listening Log / List Rating Box
    const logBox = side.createDiv({ cls: "sd-log-box" });
    logBox.createEl("strong", {
      text: listCtx
        ? `🏆 Log #${listCtx.entry.rank} (${listCtx.listFile.basename})`
        : "🎧 Log a listen"
    });

    const logGrid = logBox.createDiv({ cls: "sd-field-grid" });
    const lRatField = logGrid.createDiv({ cls: "sd-field" });
    lRatField.createEl("label", { text: `Rating (1–${scale})` });
    const initRating = listCtx ? (listCtx.entry.rating ?? album?.rating ?? "") : (album?.rating ?? "");
    const logRatingInp = lRatField.createEl("input", {
      attr: { type: "number", step: "0.5", min: "0.5", max: String(scale), placeholder: `e.g. 4.5`, value: initRating }
    });

    const lDateField = logGrid.createDiv({ cls: "sd-field" });
    lDateField.createEl("label", { text: "Date" });
    const initDate = listCtx ? (listCtx.entry.dateStr || todayIso()) : todayIso();
    const logDateInp = lDateField.createEl("input", { attr: { type: "date", value: initDate } });

    const noteArea = logBox.createEl("textarea", {
      attr: { placeholder: "First impressions, mood, standout tracks..." }
    });
    if (listCtx?.entry?.comment) noteArea.value = listCtx.entry.comment;

    const saveBtn = logBox.createEl("button", {
      cls: "sd-btn sd-btn-accent",
      text: listCtx ? "💾 Save to Album & List" : "💾 Save Listen"
    });
    saveBtn.onclick = async () => {
      const ratingVal = parseNumberRating(logRatingInp.value);
      const dateVal = logDateInp.value || todayIso();
      const commentVal = noteArea.value.trim();

      if (listCtx) {
        await this.plugin.updateListEntry(listCtx.listFile, listCtx.entry, {
          rating: ratingVal,
          dateStr: dateVal,
          comment: commentVal
        });
      }
      if (album) {
        await this.plugin.appendListeningLog(album, {
          rating: ratingVal,
          dateStr: dateVal,
          comment: commentVal,
          incrementSpin: true
        });
      }

      this.invalidateCache(false);
      new Notice(listCtx && album ? "Saved to both album note and list!" : "Listening log saved!");
      if (listCtx) this.selectedListEntry = null;
      this.render();
    };
  }

  renderFindTab(main) {
    const header = main.createDiv({ cls: "sd-header-row" });
    header.createEl("h2", { text: "Find Album" });

    const headerActions = header.createDiv({ cls: "sd-header-actions" });
    const importBtn = headerActions.createEl("button", { cls: "sd-btn", text: "📥 Import CSV" });
    importBtn.onclick = () => {
      new SpinDeckCsvImportModal(this.app, this.plugin, () => this.render()).open();
    };
    const manualBtn = headerActions.createEl("button", { cls: "sd-btn", text: "✏️ Create manually" });
    manualBtn.onclick = () => {
      this.pendingItem = {
        artist: "",
        album: "",
        year: "",
        genre: "",
        format: this.plugin.settings.defaultFormat || "FLAC",
        tracks: "",
        discs: 1,
        label: "",
        statusKey: this.plugin.settings.defaultStatus || "listened",
        rating: "",
        lastPlayed: "",
        coverUrl: "",
        saveCoverLocal: Boolean(this.plugin.settings.saveCoversLocally),
        useArtistSubfolder: Boolean(this.plugin.settings.createArtistSubfolders)
      };
      this.render();
    };

    if (!this.plugin.settings.onlineSearchEnabled) {
      const box = main.createDiv({ cls: "sd-goal-card" });
      box.createDiv({ text: "Offline mode is enabled in SpinDeck Settings." });
      box.createDiv({ cls: "sd-goal-stats", text: "You can still add albums manually using the button above, or re-enable online search in Settings." });
      return;
    }

    const subtabs = main.createDiv({ cls: "sd-subtabs" });
    const srcDefs = [
      ["itunes", "🎵 iTunes (Fast & HD Covers)"],
      ["musicbrainz", "🌐 MusicBrainz (Deep Catalog & Labels)"]
    ];
    for (const [key, lbl] of srcDefs) {
      const b = subtabs.createEl("button", {
        cls: `sd-btn ${this.onlineSource === key ? "sd-btn-accent" : ""}`,
        text: lbl
      });
      b.onclick = () => { this.onlineSource = key; this.render(); };
    }

    const controls = main.createDiv({ cls: "sd-controls-row" });
    const inp = controls.createEl("input", {
      cls: "sd-search",
      attr: { type: "text", placeholder: "Search artist or album title (press Enter)...", value: this.onlineQuery }
    });
    inp.oninput = (e) => { this.onlineQuery = e.target.value; };

    const runSearch = async () => {
      const q = this.onlineQuery.trim();
      if (!q) return;
      this.onlineLoading = true;
      this.render();
      try {
        this.onlineResults = this.onlineSource === "musicbrainz"
          ? await this.plugin.searchMusicBrainz(q)
          : await this.plugin.searchItunes(q);
      } catch (e) {
        console.error("SpinDeck online search error:", e);
        new Notice("Search failed. Check your connection or try the other provider.");
        this.onlineResults = [];
      }
      this.onlineLoading = false;
      this.render();
    };

    inp.onkeydown = (e) => { if (e.key === "Enter") runSearch(); };
    const goBtn = controls.createEl("button", { cls: "sd-btn sd-btn-accent", text: this.onlineLoading ? "Searching..." : "Search" });
    goBtn.onclick = runSearch;

    if (this.onlineLoading) {
      main.createDiv({ cls: "sd-goal-stats", text: "Searching album catalog..." });
      return;
    }

    if (!this.onlineResults.length) {
      main.createDiv({ cls: "sd-goal-stats", text: "Search for any album above to preview metadata, download cover art, and create a Markdown note." });
      return;
    }

    const grid = main.createDiv({ cls: "sd-online-grid" });
    for (const r of this.onlineResults) {
      const card = grid.createDiv({ cls: "sd-online-card" });
      const cov = card.createDiv({ cls: "sd-online-cover" });
      if (r.coverUrl) {
        const img = cov.createEl("img", { attr: { src: r.coverUrl, loading: "lazy" } });
        img.onerror = () => { cov.empty(); cov.setText("💿"); };
      } else {
        cov.setText("💿");
      }

      const body = card.createDiv({ cls: "sd-online-body" });
      body.createDiv({ cls: "sd-online-title", text: r.album });
      body.createDiv({ cls: "sd-online-meta", text: r.artist });
      body.createDiv({ cls: "sd-online-meta", text: [r.year, r.genre, r.tracks ? `${r.tracks} tracks` : ""].filter(Boolean).join(" • ") });

      const prevBtn = body.createEl("button", { cls: "sd-btn sd-btn-accent", text: "Preview & add →" });
      prevBtn.style.marginTop = "auto";
      prevBtn.onclick = () => {
        this.pendingItem = {
          ...r,
          format: this.plugin.settings.defaultFormat || "FLAC",
          statusKey: this.plugin.settings.defaultStatus || "listened",
          rating: "",
          lastPlayed: "",
          saveCoverLocal: Boolean(this.plugin.settings.saveCoversLocally),
          useArtistSubfolder: Boolean(this.plugin.settings.createArtistSubfolders)
        };
        this.render();
      };
    }
  }

  renderPreviewPanel(main) {
    const it = this.pendingItem;
    const header = main.createDiv({ cls: "sd-header-row" });
    header.createEl("h2", { text: "Preview Album Note" });
    const backBtn = header.createEl("button", { cls: "sd-btn", text: "← Back" });
    backBtn.onclick = () => { this.pendingItem = null; this.render(); };

    const card = main.createDiv({ cls: "sd-preview-card" });
    const top = card.createDiv({ cls: "sd-preview-top" });
    const cov = top.createDiv({ cls: "sd-preview-cover" });
    if (it.coverUrl) cov.createEl("img", { attr: { src: it.coverUrl } });
    else cov.setText("💿");

    const topRight = top.createDiv({ attr: { style: "flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;" } });
    const pathBox = topRight.createDiv({ cls: "sd-preview-path" });

    const grid = card.createDiv({ cls: "sd-field-grid" });
    let previewCodeEl = null;

    const updatePreview = () => {
      pathBox.setText(`📄 ${this.plugin.getTargetNotePath(it)}`);
      if (previewCodeEl) {
        const covPreview = it.saveCoverLocal && it.coverUrl
          ? `[[${sanitizeFilename(it.artist)} - ${sanitizeFilename(it.album)}.jpg]]`
          : (it.coverUrl || "");
        previewCodeEl.setText(this.plugin.buildAlbumNoteContent(it, covPreview));
      }
    };

    const addField = (label, key, type = "text") => {
      const f = grid.createDiv({ cls: "sd-field" });
      f.createEl("label", { text: label });
      const inp = f.createEl("input", { attr: { type, value: it[key] ?? "" } });
      inp.oninput = (e) => { it[key] = e.target.value; updatePreview(); };
    };

    addField("Album title", "album");
    addField("Artist", "artist");
    addField("Year", "year", "number");
    addField("Genre", "genre");
    addField("Tracks", "tracks", "number");
    addField("Discs", "discs", "number");
    addField("Record Label", "label");
    addField("Cover URL", "coverUrl");

    // Status & Format selects
    const stF = grid.createDiv({ cls: "sd-field" });
    stF.createEl("label", { text: "Status" });
    const stSel = stF.createEl("select");
    stSel.createEl("option", { value: "", text: "— None —" });
    for (const s of STATUS_DEFS) {
      const o = stSel.createEl("option", { value: s.key, text: s.en });
      if (it.statusKey === s.key) o.selected = true;
    }
    stSel.onchange = (e) => { it.statusKey = e.target.value; updatePreview(); };

    const fmtF = grid.createDiv({ cls: "sd-field" });
    fmtF.createEl("label", { text: "Format" });
    const fmtSel = fmtF.createEl("select");
    for (const f of getFormatList(this.plugin.settings.customFormats)) {
      const o = fmtSel.createEl("option", { value: f, text: f });
      if (it.format === f) o.selected = true;
    }
    fmtSel.onchange = (e) => { it.format = e.target.value; updatePreview(); };

    // Checkboxes
    const covRow = card.createEl("label", { cls: "sd-checkbox-row" });
    const covChk = covRow.createEl("input", { attr: { type: "checkbox" } });
    covChk.checked = Boolean(it.saveCoverLocal);
    covChk.onchange = (e) => { it.saveCoverLocal = e.target.checked; updatePreview(); };
    covRow.createSpan({ text: `Download cover locally into ${this.plugin.settings.coversFolder}` });

    const subRow = card.createEl("label", { cls: "sd-checkbox-row" });
    const subChk = subRow.createEl("input", { attr: { type: "checkbox" } });
    subChk.checked = Boolean(it.useArtistSubfolder);
    subChk.onchange = (e) => { it.useArtistSubfolder = e.target.checked; updatePreview(); };
    subRow.createSpan({ text: "Place inside artist subfolder (Artist/Artist - Album.md)" });

    const details = card.createEl("details");
    details.createEl("summary", { text: "Inspect generated Markdown & YAML", attr: { style: "cursor:pointer;font-size:0.86em;color:var(--text-muted);" } });
    previewCodeEl = details.createEl("pre", { cls: "sd-preview-code" });
    updatePreview();

    const saveRow = card.createDiv({ cls: "sd-header-actions" });
    const createBtn = saveRow.createEl("button", { cls: "sd-btn sd-btn-accent", text: "✓ Create album note" });
    createBtn.onclick = async () => {
      if (!it.album.trim() || !it.artist.trim()) {
        new Notice("Please enter both Artist and Album title.");
        return;
      }
      createBtn.disabled = true;
      createBtn.setText("Creating...");
      const created = await this.plugin.createAlbumNote(it);
      this.pendingItem = null;
      this.invalidateCache(false);
      this.activeTab = "library";
      if (created) this.selectedAlbumPath = created.path;
      this.render();
    };
  }
}


function sdDetectDelimiter(text) {
  const firstLine = (text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] || "");
  let inQuotes = false;
  const counts = { ",": 0, ";": 0, "\t": 0 };
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && counts[ch] !== undefined) counts[ch]++;
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","] && counts["\t"] > counts[";"]) return "\t";
  return ",";
}

function sdParseCsv(text) {
  const clean = String(text || "").replace(/^\uFEFF/, "");
  const delim = sdDetectDelimiter(clean);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(field.trim());
        if (row.some(c => c !== "")) rows.push(row);
        row = [];
        field = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(field.trim());
        if (row.some(c => c !== "")) rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field.trim());
    if (row.some(c => c !== "")) rows.push(row);
  }
  if (rows.length < 2) return { headers: [], records: [], delimiter: delim };
  const headers = rows[0].map(h => h.replace(/^\uFEFF/, "").trim());
  const records = rows.slice(1).map(r => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h.toLowerCase()] = (r[idx] || "").trim(); });
    return obj;
  });
  return { headers, records, delimiter: delim };
}

function sdNormalizeFormat(raw, fallback) {
  const s = String(raw || "").trim();
  if (!s) return fallback || "";
  const low = s.toLowerCase();
  if (/flac/.test(low)) return "FLAC";
  if (/mp3|mpeg/.test(low)) return "MP3";
  if (/m4a|aac|alac/.test(low)) return "M4A";
  if (/wav|aiff/.test(low)) return "WAV";
  if (/vinyl|\blp\b|12"|7"|10"/.test(low)) return "Vinyl";
  if (/\bcd\b|compact disc|sacd/.test(low)) return "CD";
  if (/cassette|tape|\bmc\b/.test(low)) return "Cassette";
  if (/bootleg|unofficial/.test(low)) return "Bootleg";
  if (/digital|file|download|web/.test(low)) return "Digital";
  return s.split(",")[0].trim();
}

function sdCleanDiscogsArtist(name) {
  return String(name || "").replace(/\s+\(\d+\)$/, "").trim();
}

function sdExtractYear(raw) {
  const m = String(raw || "").match(/(19|20)\d{2}/);
  return m ? m[0] : "";
}

function sdMapCsvRecords(headers, records, opts) {
  const hSet = new Set(headers.map(h => h.toLowerCase()));
  let source = "Generic / Tag&Rename / MediaMonkey";
  if (hSet.has("catalog#") || hSet.has("release_id") || hSet.has("collectionfolder")) {
    source = "Discogs";
  } else if (hSet.has("rym album") || (hSet.has("first name") && hSet.has("last name") && hSet.has("release_date"))) {
    source = "RateYourMusic";
  }

  const pick = (rec, keys) => {
    for (const k of keys) {
      if (rec[k] !== undefined && rec[k] !== "") return rec[k];
    }
    return "";
  };

  const grouped = new Map();
  for (const rec of records) {
    let artist = pick(rec, ["album artist", "albumartist", "artist", "band", "performer"]);
    if (!artist && (rec["first name"] || rec["last name"])) {
      artist = [rec["first name"], rec["last name"]].filter(Boolean).join(" ").trim();
    }
    if (source === "Discogs") artist = sdCleanDiscogsArtist(artist);

    let album = pick(rec, ["album", "title", "release", "album title", "albumtitle"]);
    if (!artist && !album) continue;
    if (!artist) artist = "Unknown Artist";
    if (!album) continue;

    const key = `${artist.toLowerCase()}||${album.toLowerCase()}`;
    const year = sdExtractYear(pick(rec, ["year", "released", "release_date", "release date", "date", "original year", "?r"]));
    const genre = pick(rec, ["genre", "genres", "style", "styles"]);
    const format = sdNormalizeFormat(pick(rec, ["format", "codec", "media", "extension", "file type", "type"]), opts.defaultFormat);
    const label = pick(rec, ["label", "publisher", "record label", "source", "skivbolag"]);
    const rawTracks = pick(rec, ["tracks", "track count", "total tracks", "totaltracks", "sp?r"]);
    const rawDiscs = pick(rec, ["discs", "disc count", "total discs", "totaldiscs", "skivor"]);
    const rawRating = pick(rec, ["rating", "betyg", "score"]);
    const status = pick(rec, ["status", "listening status"]) || opts.defaultStatus || "";
    const notes = pick(rec, ["notes", "collection notes", "comment", "comments", "review"]);
    const favRaw = pick(rec, ["favorite", "favourite", "fav"]).toLowerCase();
    const favorite = ["true", "yes", "1", "x", "ja"].includes(favRaw);

    let rating = "";
    if (rawRating && !isNaN(Number(rawRating)) && Number(rawRating) > 0) {
      let num = Number(rawRating);
      if (opts.scaleRatings && (source === "Discogs" || source === "RateYourMusic")) {
        const srcMax = source === "RateYourMusic" ? 10 : 5;
        const targetMax = Number(opts.ratingScale || 5);
        if (num <= srcMax && targetMax !== srcMax) {
          num = Math.round((num / srcMax) * targetMax * 2) / 2;
        }
      }
      rating = num;
    }

    if (grouped.has(key)) {
      const ex = grouped.get(key);
      ex._rowCount += 1;
      if (!ex.year && year) ex.year = year;
      if (!ex.genre && genre) ex.genre = genre;
      if (!ex.label && label) ex.label = label;
      if (!ex.format && format) ex.format = format;
      if (!ex.rating && rating) ex.rating = rating;
      if (!ex.notes && notes) ex.notes = notes;
      if (favorite) ex.favorite = true;
    } else {
      grouped.set(key, {
        artist,
        album,
        year,
        genre,
        format,
        label,
        tracks: rawTracks ? parseInt(rawTracks, 10) || "" : "",
        discs: rawDiscs ? parseInt(rawDiscs, 10) || 1 : 1,
        rating,
        status,
        favorite,
        notes,
        coverUrl: "",
        saveCoverLocal: false,
        _rowCount: 1
      });
    }
  }

  const items = Array.from(grouped.values()).map(it => {
    if (!it.tracks && it._rowCount > 1) it.tracks = it._rowCount;
    return it;
  });

  return { source, items };
}

class SpinDeckCsvImportModal extends Modal {
  constructor(app, plugin, onDone) {
    super(app);
    this.plugin = plugin;
    this.onDone = onDone;
    this.rawText = "";
    this.fileName = "";
    this.duplicateMode = "skip";
    this.defaultFormat = plugin.settings.defaultFormat || "FLAC";
    this.defaultStatus = "";
    this.scaleRatings = true;
    this.parsed = null;
    this.importing = false;
  }

  onOpen() {
    this.modalEl.addClass("sd-csv-modal");
    this.render();
  }

  onClose() {
    this.contentEl.empty();
  }

  reparse() {
    if (!this.rawText) {
      this.parsed = null;
      return;
    }
    const { headers, records } = sdParseCsv(this.rawText);
    const mapped = sdMapCsvRecords(headers, records, {
      defaultFormat: this.defaultFormat,
      defaultStatus: this.defaultStatus,
      scaleRatings: this.scaleRatings,
      ratingScale: this.plugin.settings.ratingScale || 5
    });
    const libMap = new Map();
    for (const a of (this.plugin.getAlbums() || [])) {
      const k = `${String(a.artist || "").trim().toLowerCase()}||${String(a.album || "").trim().toLowerCase()}`;
      if (a.file) libMap.set(k, a.file);
    }
    let existingCount = 0;
    const enriched = mapped.items.map(it => {
      const targetPath = this.plugin.getTargetNotePath(it);
      const k = `${it.artist.trim().toLowerCase()}||${it.album.trim().toLowerCase()}`;
      const existingFile = libMap.get(k) || (this.app.vault.getAbstractFileByPath(targetPath) instanceof TFile ? this.app.vault.getAbstractFileByPath(targetPath) : null);
      const exists = Boolean(existingFile);
      if (exists) existingCount++;
      return { ...it, _targetPath: targetPath, _existingFile: existingFile, _exists: exists };
    });
    this.parsed = {
      source: mapped.source,
      totalRows: records.length,
      items: enriched,
      existingCount,
      newCount: enriched.length - existingCount
    };
  }

  render() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "📥 Import Albums from CSV" });
    contentEl.createEl("p", {
      cls: "sd-csv-sub",
      text: "Supports Discogs, RateYourMusic, Tag&Rename, MediaMonkey, and generic CSV/Excel exports (comma or semicolon separated)."
    });

    // File input
    const fileRow = contentEl.createDiv({ cls: "sd-csv-file-row" });
    const fileInput = fileRow.createEl("input", {
      cls: "sd-csv-file-input",
      attr: { type: "file", accept: ".csv,.tsv,.txt,text/csv" }
    });
    fileInput.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      this.fileName = file.name;
      this.rawText = await file.text();
      this.reparse();
      this.render();
    };
    if (this.fileName) {
      fileRow.createSpan({ cls: "sd-csv-filename", text: `Loaded: ${this.fileName}` });
    }

    // Options grid
    const opts = contentEl.createDiv({ cls: "sd-csv-opts" });

    const fmtWrap = opts.createDiv({ cls: "sd-csv-field" });
    fmtWrap.createEl("label", { text: "Default format (when missing)" });
    const fmtSel = fmtWrap.createEl("select");
    ["FLAC", "MP3", "Vinyl", "CD", "Cassette", "Bootleg", "Digital", ""].forEach(v => {
      const o = fmtSel.createEl("option", { value: v, text: v || "— None —" });
      if (v === this.defaultFormat) o.selected = true;
    });
    fmtSel.onchange = () => { this.defaultFormat = fmtSel.value; this.reparse(); this.render(); };

    const stWrap = opts.createDiv({ cls: "sd-csv-field" });
    stWrap.createEl("label", { text: "Default status (when missing)" });
    const stSel = stWrap.createEl("select");
    const statusOpts = ["", "Listened", "To Listen", "In Rotation", "Wishlist"];
    statusOpts.forEach(v => {
      const o = stSel.createEl("option", { value: v, text: v || "— None (empty) —" });
      if (v === this.defaultStatus) o.selected = true;
    });
    stSel.onchange = () => { this.defaultStatus = stSel.value; this.reparse(); this.render(); };

    const dupWrap = opts.createDiv({ cls: "sd-csv-field" });
    dupWrap.createEl("label", { text: "If album note already exists" });
    const dupSel = dupWrap.createEl("select");
    [
      { v: "skip", t: "Skip existing (safe)" },
      { v: "fill", t: "Fill empty fields only" }
    ].forEach(item => {
      const o = dupSel.createEl("option", { value: item.v, text: item.t });
      if (item.v === this.duplicateMode) o.selected = true;
    });
    dupSel.onchange = () => { this.duplicateMode = dupSel.value; };

    const scaleWrap = opts.createDiv({ cls: "sd-csv-field sd-csv-check" });
    const scaleLbl = scaleWrap.createEl("label");
    const scaleChk = scaleLbl.createEl("input", { attr: { type: "checkbox" } });
    scaleChk.checked = this.scaleRatings;
    scaleChk.onchange = () => { this.scaleRatings = scaleChk.checked; this.reparse(); this.render(); };
    scaleLbl.appendText(" Scale Discogs/RYM ratings to my rating scale");

    // Preview & stats
    if (this.parsed) {
      const p = this.parsed;
      const stats = contentEl.createDiv({ cls: "sd-csv-stats" });
      stats.createSpan({ cls: "sd-csv-pill", text: `Format: ${p.source}` });
      stats.createSpan({ cls: "sd-csv-pill", text: `Rows: ${p.totalRows}` });
      stats.createSpan({ cls: "sd-csv-pill sd-csv-pill-new", text: `New albums: ${p.newCount}` });
      stats.createSpan({ cls: "sd-csv-pill", text: `Already in vault: ${p.existingCount}` });

      if (p.items.length === 0) {
        contentEl.createEl("p", { cls: "sd-csv-warn", text: "No valid albums found. Make sure the CSV has Artist and Album/Title columns." });
      } else {
        const previewWrap = contentEl.createDiv({ cls: "sd-csv-preview-wrap" });
        const table = previewWrap.createEl("table", { cls: "sd-csv-table" });
        const thead = table.createEl("thead").createEl("tr");
        ["Artist", "Album", "Year", "Format", "Status"].forEach(h => thead.createEl("th", { text: h }));
        const tbody = table.createEl("tbody");
        p.items.slice(0, 8).forEach(it => {
          const tr = tbody.createEl("tr");
          tr.createEl("td", { text: it.artist });
          tr.createEl("td", { text: it.album });
          tr.createEl("td", { text: it.year || "—" });
          tr.createEl("td", { text: it.format || "—" });
          tr.createEl("td", {
            cls: it._exists ? "sd-csv-exists" : "sd-csv-new",
            text: it._exists ? "Exists" : "New"
          });
        });
        if (p.items.length > 8) {
          contentEl.createEl("div", {
            cls: "sd-csv-more",
            text: `Showing first 8 of ${p.items.length} unique albums.`
          });
        }
      }
    }

    // Action buttons
    const footer = contentEl.createDiv({ cls: "sd-csv-footer" });
    const cancelBtn = footer.createEl("button", { cls: "sd-btn", text: "Cancel" });
    cancelBtn.onclick = () => this.close();

    const canImport = Boolean(this.parsed && this.parsed.items.length > 0 && !this.importing);
    const label = this.importing
      ? "Importing..."
      : (this.parsed ? `Import ${this.duplicateMode === "fill" ? this.parsed.items.length : this.parsed.newCount} album(s)` : "Import");
    const runBtn = footer.createEl("button", { cls: "sd-btn mod-cta", text: label });
    runBtn.disabled = !canImport;
    runBtn.onclick = () => this.runImport(runBtn);
  }

  async runImport(runBtn) {
    if (!this.parsed || this.importing) return;
    this.importing = true;
    runBtn.disabled = true;

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const items = this.parsed.items;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      runBtn.textContent = `Importing ${i + 1} / ${items.length}...`;
      const fullPath = it._targetPath;
      const existing = this.app.vault.getAbstractFileByPath(fullPath);

      if (existing instanceof TFile) {
        if (this.duplicateMode === "fill") {
          let changed = false;
          await this.app.fileManager.processFrontMatter(existing, (fm) => {
            const isSv = ("?r" in fm || "betyg" in fm || "skivbolag" in fm);
            const setIfEmpty = (k, val) => {
              if (val === "" || val === null || val === undefined) return;
              if (fm[k] === undefined || fm[k] === null || fm[k] === "") {
                fm[k] = val;
                changed = true;
              }
            };
            setIfEmpty(isSv ? "?r" : "year", it.year ? Number(it.year) || it.year : "");
            setIfEmpty("genre", it.genre);
            setIfEmpty("format", it.format);
            setIfEmpty(isSv ? "skivbolag" : "label", it.label);
            setIfEmpty(isSv ? "sp?r" : "tracks", it.tracks);
            setIfEmpty(isSv ? "skivor" : "discs", it.discs > 1 ? it.discs : "");
            setIfEmpty(isSv ? "betyg" : "rating", it.rating);
            setIfEmpty("status", it.status);
            if (it.favorite && !fm.favorite) { fm.favorite = true; changed = true; }
          });
          if (changed) updatedCount++;
          else skippedCount++;
        } else {
          skippedCount++;
        }
        continue;
      }

      const parentDir = fullPath.includes("/") ? fullPath.slice(0, fullPath.lastIndexOf("/")) : "";
      if (parentDir) await ensureVaultFolder(this.app, parentDir);
      const md = this.plugin.buildAlbumNoteContent(it, "");
      const created = await this.app.vault.create(fullPath, md);

      if (it.rating || it.status || it.favorite) {
        await this.app.fileManager.processFrontMatter(created, (fm) => {
          const isSv = ("?r" in fm || "betyg" in fm || "skivbolag" in fm);
          if (it.rating && !fm[isSv ? "betyg" : "rating"]) fm[isSv ? "betyg" : "rating"] = it.rating;
          if (it.status && !fm.status) fm.status = it.status;
          if (it.favorite) fm.favorite = true;
        });
      }
      if (it.notes) {
        await this.app.vault.append(created, `\n## Notes\n${it.notes}\n`);
      }
      createdCount++;
    }

    new Notice(`SpinDeck CSV import done: ${createdCount} added, ${updatedCount} updated, ${skippedCount} skipped.`);
    this.importing = false;
    this.close();
    if (this.onDone) this.onDone();
  }
}

class SpinDeckSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.openSections = new Set(["core"]);
  }

  createAccordion(containerEl, key, title) {
    const details = containerEl.createEl("details", { cls: "sd-accordion" });
    if (this.openSections.has(key)) details.setAttr("open", "");
    details.createEl("summary", { text: title });
    details.addEventListener("toggle", () => {
      if (details.open) this.openSections.add(key);
      else this.openSections.delete(key);
    });
    return details.createDiv({ cls: "sd-accordion-body" });
  }

  addFolderSetting(parentEl, { name, desc, placeholder, value, onSave, datalistId }) {
    return new Setting(parentEl)
      .setName(name)
      .setDesc(desc)
      .addText(text => {
        text.setPlaceholder(placeholder).setValue(value || "").onChange(async (v) => await onSave(v.trim()));
        text.inputEl.addClass("sd-wide-input");
        if (datalistId) text.inputEl.setAttr("list", datalistId);
      });
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "SpinDeck — Music Library & Listening Journal" });
    containerEl.createDiv({ cls: "sd-settings-hint", text: "Click any section below to expand." });

    const datalistId = "sd-vault-folders";
    const datalist = containerEl.createEl("datalist", { attr: { id: datalistId } });
    const folders = collectFolderPaths(this.app.vault.getRoot())
      .sort((a, b) => a.localeCompare(b));
    for (const fp of folders) datalist.createEl("option", { attr: { value: fp } });

    // 1. Core Setup
    const core = this.createAccordion(containerEl, "core", "📁 Core Setup");
    this.addFolderSetting(core, {
      name: "Album notes folder (.md)",
      desc: "Vault folder containing your album notes (subfolders per artist are scanned automatically).",
      placeholder: "Albums",
      value: this.plugin.settings.albumsFolder,
      datalistId,
      onSave: async (v) => { this.plugin.settings.albumsFolder = v; await this.plugin.saveSettings(); }
    });

    new Setting(core)
      .setName("Save album covers locally (Offline mode)")
      .setDesc("Download album covers into your vault instead of keeping external URLs.")
      .addToggle(t => t.setValue(Boolean(this.plugin.settings.saveCoversLocally)).onChange(async v => {
        this.plugin.settings.saveCoversLocally = v; await this.plugin.saveSettings(); this.display();
      }));

    if (this.plugin.settings.saveCoversLocally) {
      this.addFolderSetting(core, {
        name: "Local album covers folder",
        desc: "Vault folder where downloaded covers are stored.",
        placeholder: "Attachments/Covers",
        value: this.plugin.settings.coversFolder,
        datalistId,
        onSave: async (v) => { this.plugin.settings.coversFolder = v; await this.plugin.saveSettings(); }
      });
    }

    new Setting(core)
      .setName("Enable online album search")
      .setDesc("Turn off for 100% offline mode (hides iTunes and MusicBrainz lookups).")
      .addToggle(t => t.setValue(this.plugin.settings.onlineSearchEnabled !== false).onChange(async v => {
        this.plugin.settings.onlineSearchEnabled = v; await this.plugin.saveSettings();
      }));

    new Setting(core)
      .setName("Annual listening goal (albums)")
      .setDesc("Progress bar at the top of Library. Set to 0 to hide.")
      .addText(t => t.setPlaceholder("100").setValue(String(this.plugin.settings.annualGoal ?? 100)).onChange(async v => {
        this.plugin.settings.annualGoal = Math.max(0, parseInt(v, 10) || 0); await this.plugin.saveSettings();
      }));

    // 2. Metadata & Ratings
    const meta = this.createAccordion(containerEl, "meta", "📝 Metadata, Ratings & Formats");
    new Setting(meta)
      .setName("Metadata / YAML schema")
      .setDesc("Property names used when writing new notes. Both Swedish and English notes are always readable.")
      .addDropdown(d => d
        .addOption("sv", "Swedish (typ, år, betyg, spårantal, skivbolag...)")
        .addOption("en", "English (type, year, rating, tracks, label...)")
        .setValue(this.plugin.settings.metadataSchema || "en")
        .onChange(async v => { this.plugin.settings.metadataSchema = v; await this.plugin.saveSettings(); }));

    new Setting(meta)
      .setName("Rating scale")
      .setDesc("Choose 1–5, 1–6 (Terningkast), or 1–10 with half-steps.")
      .addDropdown(d => d
        .addOption("5", "1 – 5 (half-steps)")
        .addOption("6", "1 – 6 (half-steps)")
        .addOption("10", "1 – 10 (half-steps)")
        .setValue(String(this.plugin.settings.ratingScale || 6))
        .onChange(async v => { this.plugin.settings.ratingScale = Number(v); await this.plugin.saveSettings(); }));

    new Setting(meta)
      .setName("Create artist subfolders for new albums")
      .setDesc("Organizes new notes as AlbumsFolder/Artist/Artist - Album.md.")
      .addToggle(t => t.setValue(this.plugin.settings.createArtistSubfolders !== false).onChange(async v => {
        this.plugin.settings.createArtistSubfolders = v; await this.plugin.saveSettings();
      }));

    new Setting(meta)
      .setName("Filename template")
      .setDesc("Tokens: {{artist}}, {{album}}, {{year}}.")
      .addText(t => {
        t.setPlaceholder("{{artist}} - {{album}}").setValue(this.plugin.settings.filenameTemplate || "{{artist}} - {{album}}")
          .onChange(async v => { this.plugin.settings.filenameTemplate = v.trim() || "{{artist}} - {{album}}"; await this.plugin.saveSettings(); });
        t.inputEl.addClass("sd-wide-input");
      });

    new Setting(meta)
      .setName("Formats & services")
      .setDesc("Comma-separated list shown in Format dropdowns.")
      .addTextArea(t => {
        t.setValue(this.plugin.settings.customFormats || DEFAULT_SETTINGS.customFormats)
          .onChange(async v => { this.plugin.settings.customFormats = v; await this.plugin.saveSettings(); });
        t.inputEl.rows = 2;
        t.inputEl.addClass("sd-wide-input");
      });

    new Setting(meta)
      .setName("Albums per page (Performance)")
      .setDesc("Number of albums rendered per batch in large collections.")
      .addText(t => t.setPlaceholder("60").setValue(String(this.plugin.settings.pageSize || 60)).onChange(async v => {
        this.plugin.settings.pageSize = Math.max(20, parseInt(v, 10) || 60); await this.plugin.saveSettings();
      }));

    // 3. Daily Notes
    const daily = this.createAccordion(containerEl, "daily", "📅 Daily Notes Mirroring");
    new Setting(daily)
      .setName("Mirror listening logs to Daily Note")
      .setDesc("Automatically add logged albums to today's Daily Note (supports nested year/month folders).")
      .addToggle(t => t.setValue(Boolean(this.plugin.settings.mirrorToDailyNote)).onChange(async v => {
        this.plugin.settings.mirrorToDailyNote = v; await this.plugin.saveSettings(); this.display();
      }));

    if (this.plugin.settings.mirrorToDailyNote) {
      this.addFolderSetting(daily, {
        name: "Daily Notes root folder",
        desc: "Root folder containing your Daily Notes.",
        placeholder: "Daily Notes",
        value: this.plugin.settings.dailyNotesFolder,
        datalistId,
        onSave: async (v) => { this.plugin.settings.dailyNotesFolder = v; await this.plugin.saveSettings(); }
      });

      new Setting(daily)
        .setName("Daily Note date format")
        .addText(t => t.setPlaceholder("YYYY-MM-DD").setValue(this.plugin.settings.dailyNoteFormat || "YYYY-MM-DD")
          .onChange(async v => { this.plugin.settings.dailyNoteFormat = v.trim() || "YYYY-MM-DD"; await this.plugin.saveSettings(); }));

      new Setting(daily)
        .setName("Save to Daily Note Properties (YAML)")
        .addToggle(t => t.setValue(this.plugin.settings.dailyNoteMirrorProperties !== false).onChange(async v => {
          this.plugin.settings.dailyNoteMirrorProperties = v; await this.plugin.saveSettings(); this.display();
        }));

      if (this.plugin.settings.dailyNoteMirrorProperties !== false) {
        new Setting(daily)
          .setName("Albums property name")
          .addText(t => t.setPlaceholder("listening").setValue(this.plugin.settings.dailyNoteAlbumsProp || "listening")
            .onChange(async v => { this.plugin.settings.dailyNoteAlbumsProp = v.trim(); await this.plugin.saveSettings(); }));
      }

      new Setting(daily)
        .setName("Also append log line in note body")
        .addToggle(t => t.setValue(this.plugin.settings.dailyNoteMirrorBody !== false).onChange(async v => {
          this.plugin.settings.dailyNoteMirrorBody = v; await this.plugin.saveSettings(); this.display();
        }));

      if (this.plugin.settings.dailyNoteMirrorBody !== false) {
        new Setting(daily)
          .setName("Daily Note heading (Optional)")
          .addText(t => t.setPlaceholder("## 🎧 Listening").setValue(this.plugin.settings.dailyNoteHeading || "")
            .onChange(async v => { this.plugin.settings.dailyNoteHeading = v.trim(); await this.plugin.saveSettings(); }));
      }
    }
  }
}

module.exports = SpinDeckPlugin;
