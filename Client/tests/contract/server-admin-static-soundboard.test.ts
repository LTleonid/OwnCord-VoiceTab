// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because the Go module carries no JavaScript engine. See
// docs/contributing.md#testing for the membership rule.
//
// Soundboard page: upload validation (name, emoji, volume, audio formats, <=15s
// duration, no file-size or count limits), authenticated preview toggle, edit
// modal, delete confirmation, and server errors shown as sent.
import { describe, it, expect, afterEach, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  adminHtmlWithBridge,
  loadPanelWithFetch,
  scriptedPanelFetch,
  settlePanel,
} from "../helpers/adminPanelFetch";

const BRIDGE = `<script>
window.__test = {
  get state(){return state},
  get nav(){return NAV},
  renderSoundboard, uploadSoundboard, openEditSoundboard, saveSoundboard,
  confirmDeleteSoundboard, deleteSoundboard, previewSoundboard,
  soundboardFileProblem, soundboardNameProblem, soundboardEmojiProblem, soundboardVolumeProblem
};
</script>`;
const HTML = adminHtmlWithBridge(BRIDGE);

interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

interface Bridge {
  state: { token: string; me: unknown };
  nav: { id?: string; allowed?: () => boolean }[];
  renderSoundboard: () => Promise<string>;
  uploadSoundboard: () => Promise<void>;
  openEditSoundboard: (id: number, name: string, emoji: string, volume: number) => void;
  saveSoundboard: (id: number) => Promise<void>;
  confirmDeleteSoundboard: (id: number, name: string) => void;
  deleteSoundboard: (id: number) => Promise<void>;
  previewSoundboard: (id: number, url: string, volume: number) => Promise<void>;
  soundboardFileProblem: (f: { name?: string; type: string; size: number } | null) => string;
  soundboardNameProblem: (n: string) => string;
  soundboardEmojiProblem: (e: string) => string;
  soundboardVolumeProblem: (v: unknown) => string;
}

const LIST = [
  {
    id: 1,
    name: "Airhorn",
    emoji: "🎺",
    volume: 80,
    duration_ms: 1500,
    url: "/api/v1/soundboard/1/audio",
  },
  {
    id: 2,
    name: "Sad Trombone",
    emoji: null,
    volume: 100,
    duration_ms: 0,
    url: "/api/v1/soundboard/2/audio",
  },
];

const SOUNDBOARD_URL = "/api/v1/soundboard";

type Reply = { status?: number; json?: unknown; text?: string };

async function boot(
  calls: Call[],
  reply: (method: string, path: string) => Reply = () => ({ json: LIST }),
  prepare?: (win: JSDOM["window"]) => void,
): Promise<{ dom: JSDOM; bridge: Bridge; doc: Document }> {
  const soundPath = (url: string) =>
    url.startsWith(SOUNDBOARD_URL) ? url.slice(SOUNDBOARD_URL.length) || "/" : null;
  const innerFetch = scriptedPanelFetch(
    ({ method, url, body, headers }) => {
      const path = soundPath(url);
      if (path !== null) calls.push({ method, path, body, headers });
    },
    (path, method) => {
      if (path === "/setup/status") return { json: { needs_setup: false } };
      const soundboard = soundPath(path);
      if (soundboard === null) return { json: {} };
      const r = reply(method, soundboard);
      return {
        status: r.status,
        text: r.text ?? (r.json === undefined ? "" : JSON.stringify(r.json)),
      };
    },
  );
  let domRef: JSDOM | undefined;
  const fetchWithBlob: typeof fetch = async (input, opts) => {
    const res = await innerFetch(input, opts);
    return Object.assign(res, {
      blob: async () =>
        new domRef!.window.Blob([new domRef!.window.Uint8Array([0x49, 0x44, 0x33])], {
          type: "audio/mpeg",
        }),
    });
  };
  const dom = loadPanelWithFetch(HTML, fetchWithBlob, prepare);
  domRef = dom;
  const bridge = await settlePanel<Bridge>(dom);
  calls.length = 0;
  bridge.state.token = "tok";
  (bridge.state as unknown as { me: unknown }).me = {
    id: 1,
    permissions: 0x40000000,
    role_position: 100,
    is_owner: true,
  };
  return { dom, bridge, doc: dom.window.document };
}

function fill(doc: Document, id: string, value: string): void {
  (doc.getElementById(id) as HTMLInputElement).value = value;
}

function pickAudioFile(
  dom: JSDOM,
  doc: Document,
  file: { name: string; type: string; size: number },
): void {
  const f = new dom.window.File([new Uint8Array(Math.min(file.size, 64))], file.name, {
    type: file.type,
  });
  if (file.size > 64) {
    Object.defineProperty(f, "size", { value: file.size });
  }
  const input = doc.getElementById("soundboardFile") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [f], configurable: true });
}

const toast = (doc: Document): string => doc.getElementById("toast")?.textContent ?? "";

interface AudioStubControls {
  instances: Array<{
    src: string;
    volume: number;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }>;
  createdUrls: string[];
  revokedUrls: string[];
}

function installAudioStub(
  win: JSDOM["window"],
  opts: { duration?: number; error?: boolean; hangMetadata?: boolean } = {},
): AudioStubControls {
  const controls: AudioStubControls = {
    instances: [],
    createdUrls: [],
    revokedUrls: [],
  };
  Object.defineProperty(win.URL, "createObjectURL", {
    value: () => {
      const url = `blob:mock-${controls.createdUrls.length + 1}`;
      controls.createdUrls.push(url);
      return url;
    },
    configurable: true,
  });
  Object.defineProperty(win.URL, "revokeObjectURL", {
    value: (url: string) => {
      controls.revokedUrls.push(url);
    },
    configurable: true,
  });
  class MockAudio {
    preload = "";
    duration = opts.duration ?? 0;
    volume = 1;
    onloadedmetadata: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onended: (() => void) | null = null;
    play = vi.fn(async () => {});
    pause = vi.fn(() => {});
    private _src = "";
    constructor(src?: string) {
      controls.instances.push(this);
      if (src) this.src = src;
    }
    get src(): string {
      return this._src;
    }
    set src(v: string) {
      this._src = v;
      if (v && !opts.hangMetadata) {
        win.setTimeout(() => {
          if (opts.error) this.onerror?.();
          else this.onloadedmetadata?.();
        }, 0);
      }
    }
  }
  (win as unknown as { Audio: unknown }).Audio = MockAudio;
  return controls;
}

describe("Server/admin/static — Soundboard", () => {
  let dom: JSDOM | undefined;
  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  it("is a navigation entry gated on MANAGE_SERVER, right after Stickers", async () => {
    const booted = await boot([]);
    dom = booted.dom;
    const ids = booted.bridge.nav.map((n) => n.id);
    expect(ids.indexOf("soundboard")).toBe(ids.indexOf("stickers") + 1);
    expect(booted.bridge.nav.find((n) => n.id === "soundboard")?.allowed?.()).toBe(true);
    (booted.bridge.state as unknown as { me: unknown }).me = {
      id: 2,
      permissions: 0,
      role_position: 1,
    };
    expect(booted.bridge.nav.find((n) => n.id === "soundboard")?.allowed?.()).toBe(false);
  });

  it("lists clips with preview, emoji, name, duration and volume using the session token", async () => {
    const calls: Call[] = [];
    const booted = await boot(calls);
    dom = booted.dom;
    const html = await booted.bridge.renderSoundboard();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/" });
    expect(calls[0]!.headers["Authorization"]).toBe("Bearer tok");
    expect(html).toContain("Installed (2)");
    expect(html).toContain('data-action="previewSoundboard"');
    expect(html).toContain("▶");
    expect(html).toContain("🎺");
    expect(html).toContain("Airhorn");
    expect(html).toContain("1.5s");
    expect(html).toContain("80%");
    expect(html).toContain("Sad Trombone");
    expect(html).toContain("—");
    expect(html).toContain("100%");
    expect(html).toContain('data-action="openEditSoundboard"');
    expect(html).toContain('data-action="confirmDeleteSoundboard"');
  });

  it("shows an empty line when there are no soundboard clips", async () => {
    const booted = await boot([], () => ({ json: [] }));
    dom = booted.dom;
    expect(await booted.bridge.renderSoundboard()).toContain("No soundboard clips yet");
  });

  it("shows the server's message when the list cannot load", async () => {
    const booted = await boot([], () => ({
      status: 403,
      json: { message: "Manage Server required" },
    }));
    dom = booted.dom;
    expect(await booted.bridge.renderSoundboard()).toContain("Manage Server required");
  });

  describe("client-side checks", () => {
    it("name: 2-32 of Unicode letters (Latin & Cyrillic), digits, space, underscore, hyphen", async () => {
      const booted = await boot([]);
      dom = booted.dom;
      const { soundboardNameProblem: p } = booted.bridge;
      expect(p("ab")).toBe("");
      expect(p("A".repeat(32))).toBe("");
      expect(p("Звук_1-2 тест")).toBe("");
      expect(p("a")).not.toBe("");
      expect(p("A".repeat(33))).not.toBe("");
      expect(p("no:colons")).not.toBe("");
    });

    it("emoji and volume: optional <=64 emoji, integer volume 10..100", async () => {
      const booted = await boot([]);
      dom = booted.dom;
      const { soundboardEmojiProblem: ep, soundboardVolumeProblem: vp } = booted.bridge;
      expect(ep("")).toBe("");
      expect(ep("🎺".repeat(32))).toBe("");
      expect(ep("x".repeat(65))).not.toBe("");
      expect(vp(10)).toBe("");
      expect(vp(100)).toBe("");
      expect(vp("75")).toBe("");
      expect(vp(9)).not.toBe("");
      expect(vp(101)).not.toBe("");
      expect(vp(50.5)).not.toBe("");
      expect(vp("abc")).not.toBe("");
      expect(vp("")).not.toBe("");
    });

    it("file: MP3, OGG, WAV, or WebM with no file-size limit", async () => {
      const booted = await boot([]);
      dom = booted.dom;
      const { soundboardFileProblem: p } = booted.bridge;
      expect(p({ type: "audio/mpeg", size: 25 * 1024 * 1024 })).toBe("");
      expect(p({ type: "audio/ogg", size: 10 })).toBe("");
      expect(p({ type: "audio/ogg; codecs=opus", size: 10 })).toBe("");
      expect(p({ type: "audio/wav", size: 10 })).toBe("");
      expect(p({ type: "audio/x-wav", size: 10 })).toBe("");
      expect(p({ type: "audio/wave", size: 10 })).toBe("");
      expect(p({ type: "audio/webm", size: 10 })).toBe("");
      expect(p({ type: "video/webm", size: 10 })).toBe("");
      expect(p({ name: "clip.ogg", type: "", size: 10 })).toBe("");
      expect(p({ name: "clip.txt", type: "", size: 10 })).toContain("MP3, OGG, WAV or WebM");
      expect(p({ type: "image/png", size: 10 })).toContain("MP3, OGG, WAV or WebM");
      expect(p(null)).toContain("Choose an audio file");
    });

    it("an invalid upload never reaches the network", async () => {
      const calls: Call[] = [];
      const booted = await boot(calls);
      dom = booted.dom;
      const { bridge, doc } = booted;
      doc.getElementById("content")!.innerHTML = await bridge.renderSoundboard();
      calls.length = 0;

      fill(doc, "soundboardName", "x");
      pickAudioFile(dom, doc, { name: "horn.mp3", type: "audio/mpeg", size: 100 });
      await bridge.uploadSoundboard();
      expect(toast(doc)).toContain("Name must be 2-32");

      fill(doc, "soundboardName", "Horn");
      fill(doc, "soundboardVolume", "5");
      await bridge.uploadSoundboard();
      expect(toast(doc)).toContain("10 and 100");

      fill(doc, "soundboardVolume", "90");
      pickAudioFile(dom, doc, { name: "img.png", type: "image/png", size: 100 });
      await bridge.uploadSoundboard();
      expect(toast(doc)).toContain("MP3, OGG, WAV or WebM");
      expect(calls).toEqual([]);
    });
  });

  describe("upload", () => {
    async function ready(
      reply: (m: string, p: string) => Reply,
      prepare?: (win: JSDOM["window"]) => void,
    ) {
      const calls: Call[] = [];
      const booted = await boot(calls, reply, prepare);
      dom = booted.dom;
      booted.doc.getElementById("content")!.innerHTML = await booted.bridge.renderSoundboard();
      calls.length = 0;
      return { calls, ...booted };
    }

    it("posts multipart with name, emoji, volume, duration_ms and file", async () => {
      let controls!: AudioStubControls;
      const {
        calls,
        bridge,
        doc,
        dom: d,
      } = await ready(
        (m) => (m === "POST" ? { status: 201, json: LIST[0] } : { json: LIST }),
        (win) => {
          controls = installAudioStub(win, { duration: 3.25 });
        },
      );
      fill(doc, "soundboardName", " Airhorn ");
      fill(doc, "soundboardEmoji", "🎺");
      fill(doc, "soundboardVolume", "85");
      pickAudioFile(d, doc, { name: "horn.mp3", type: "audio/mpeg", size: 120 });
      await bridge.uploadSoundboard();
      const post = calls.find((c) => c.method === "POST")!;
      const body = post.body as FormData;
      expect(body.get("name")).toBe("Airhorn");
      expect(body.get("emoji")).toBe("🎺");
      expect(body.get("volume")).toBe("85");
      expect(body.get("duration_ms")).toBe("3250");
      expect((body.get("file") as File).name).toBe("horn.mp3");
      expect(post.headers["Content-Type"]).toBeUndefined();
      expect(controls.revokedUrls.length).toBe(1);
      expect(toast(doc)).toContain("Added soundboard clip Airhorn");
    });

    it("rejects clips longer than 15 seconds locally before uploading", async () => {
      const {
        calls,
        bridge,
        doc,
        dom: d,
      } = await ready(
        (m) => (m === "POST" ? { status: 201, json: LIST[0] } : { json: LIST }),
        (win) => {
          installAudioStub(win, { duration: 15.1 });
        },
      );
      fill(doc, "soundboardName", "Long Clip");
      pickAudioFile(d, doc, { name: "long.ogg", type: "audio/ogg", size: 100 });
      await bridge.uploadSoundboard();
      expect(calls.some((c) => c.method === "POST")).toBe(false);
      expect(toast(doc)).toContain("Clip must be at most 15 seconds");
    });

    it("falls back to duration_ms=0 without hanging when audio codecs are unavailable", async () => {
      const {
        calls,
        bridge,
        doc,
        dom: d,
      } = await ready((m) => (m === "POST" ? { status: 201, json: LIST[1] } : { json: LIST }));
      fill(doc, "soundboardName", "No Codec");
      pickAudioFile(d, doc, { name: "clip.webm", type: "audio/webm", size: 100 });
      await bridge.uploadSoundboard();
      const post = calls.find((c) => c.method === "POST")!;
      const body = post.body as FormData;
      expect(body.get("duration_ms")).toBe("0");
      expect(body.get("volume")).toBe("100");
    });

    it.each([
      [409, "that soundboard clip name is already taken"],
      [413, "request body too large"],
      [400, "soundboard clip must be at most 15 seconds"],
    ])("shows the server's message for a %i", async (status, message) => {
      const {
        bridge,
        doc,
        dom: d,
      } = await ready((m) => (m === "POST" ? { status, json: { message } } : { json: LIST }));
      fill(doc, "soundboardName", "Airhorn");
      pickAudioFile(d, doc, { name: "horn.mp3", type: "audio/mpeg", size: 100 });
      await bridge.uploadSoundboard();
      expect(toast(doc)).toContain(message);
    });

    it("explains a bare 413 from the body-size guard", async () => {
      const {
        bridge,
        doc,
        dom: d,
      } = await ready((m) => (m === "POST" ? { status: 413, text: "" } : { json: LIST }));
      fill(doc, "soundboardName", "Airhorn");
      pickAudioFile(d, doc, { name: "horn.mp3", type: "audio/mpeg", size: 100 });
      await bridge.uploadSoundboard();
      expect(toast(doc)).toContain("too large");
    });
  });

  describe("edit", () => {
    it("PATCHes name, emoji and volume and closes the dialog", async () => {
      const calls: Call[] = [];
      const booted = await boot(calls, (m) => (m === "PATCH" ? { json: LIST[0] } : { json: LIST }));
      dom = booted.dom;
      const { bridge, doc } = booted;
      bridge.openEditSoundboard(1, "Airhorn", "🎺", 80);
      expect((doc.getElementById("soundboardEditName") as HTMLInputElement).value).toBe("Airhorn");
      expect((doc.getElementById("soundboardEditEmoji") as HTMLInputElement).value).toBe("🎺");
      expect((doc.getElementById("soundboardEditVolume") as HTMLInputElement).value).toBe("80");
      fill(doc, "soundboardEditName", "Big Horn");
      fill(doc, "soundboardEditEmoji", "");
      fill(doc, "soundboardEditVolume", "65");
      await bridge.saveSoundboard(1);
      const patch = calls.find((c) => c.method === "PATCH")!;
      expect(patch.path).toBe("/1");
      expect(patch.body).toEqual({ name: "Big Horn", emoji: "", volume: 65 });
      expect(patch.headers["Content-Type"]).toBe("application/json");
      expect(toast(doc)).toContain("Soundboard clip updated");
    });

    it("refuses invalid name or volume locally and shows a 409 from the server", async () => {
      const calls: Call[] = [];
      const booted = await boot(calls, (m) =>
        m === "PATCH" ? { status: 409, json: { message: "name already taken" } } : { json: LIST },
      );
      dom = booted.dom;
      const { bridge, doc } = booted;
      bridge.openEditSoundboard(1, "Airhorn", "", 80);
      fill(doc, "soundboardEditName", "x");
      await bridge.saveSoundboard(1);
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
      expect(toast(doc)).toContain("Name must be 2-32");

      fill(doc, "soundboardEditName", "Sad Trombone");
      fill(doc, "soundboardEditVolume", "120");
      await bridge.saveSoundboard(1);
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
      expect(toast(doc)).toContain("10 and 100");

      fill(doc, "soundboardEditVolume", "90");
      await bridge.saveSoundboard(1);
      expect(toast(doc)).toContain("name already taken");
    });
  });

  describe("delete", () => {
    it("asks first, then deletes", async () => {
      const calls: Call[] = [];
      const booted = await boot(calls, (m) => (m === "DELETE" ? { status: 204 } : { json: LIST }));
      dom = booted.dom;
      const { bridge, doc } = booted;
      bridge.confirmDeleteSoundboard(2, "Sad Trombone");
      expect(calls).toEqual([]);
      const modal = doc.getElementById("modalInner")!.textContent ?? "";
      expect(modal).toContain("Sad Trombone");
      await bridge.deleteSoundboard(2);
      expect(calls.find((c) => c.method === "DELETE")?.path).toBe("/2");
      expect(toast(doc)).toContain("Soundboard clip deleted");
    });

    it("shows the server's message when the delete fails", async () => {
      const booted = await boot([], (m) =>
        m === "DELETE" ? { status: 404, json: { message: "clip not found" } } : { json: LIST },
      );
      dom = booted.dom;
      await booted.bridge.deleteSoundboard(9);
      expect(toast(booted.doc)).toContain("clip not found");
    });
  });

  describe("preview", () => {
    it("fetches authenticated audio, toggles play/stop, and stops the previous clip when switching", async () => {
      let controls!: AudioStubControls;
      const calls: Call[] = [];
      const booted = await boot(
        calls,
        () => ({ json: LIST }),
        (win) => {
          controls = installAudioStub(win, { hangMetadata: true });
        },
      );
      dom = booted.dom;
      const { bridge, doc } = booted;
      doc.getElementById("content")!.innerHTML = await bridge.renderSoundboard();
      calls.length = 0;

      const btn1 = doc.querySelector('[data-soundboard-preview="1"]')!;
      const btn2 = doc.querySelector('[data-soundboard-preview="2"]')!;
      expect(btn1.textContent).toBe("▶");

      await bridge.previewSoundboard(1, "/api/v1/soundboard/1/audio", 80);
      expect(calls[0]).toMatchObject({ method: "GET", path: "/1/audio" });
      expect(calls[0]!.headers["Authorization"]).toBe("Bearer tok");
      expect(controls.instances.length).toBe(1);
      expect(controls.instances[0]!.volume).toBeCloseTo(0.8);
      expect(controls.instances[0]!.play).toHaveBeenCalledTimes(1);
      expect(btn1.textContent).toBe("■");
      expect(btn1.getAttribute("aria-pressed")).toBe("true");

      await bridge.previewSoundboard(2, "/api/v1/soundboard/2/audio", 100);
      expect(controls.instances[0]!.pause).toHaveBeenCalledTimes(1);
      expect(controls.revokedUrls).toContain("blob:mock-1");
      expect(btn1.textContent).toBe("▶");
      expect(btn1.getAttribute("aria-pressed")).toBe("false");
      expect(controls.instances.length).toBe(2);
      expect(controls.instances[1]!.volume).toBeCloseTo(1);
      expect(btn2.textContent).toBe("■");

      await bridge.previewSoundboard(2, "/api/v1/soundboard/2/audio", 100);
      expect(controls.instances[1]!.pause).toHaveBeenCalledTimes(1);
      expect(controls.revokedUrls).toContain("blob:mock-2");
      expect(btn2.textContent).toBe("▶");
    });

    it("resets the button and shows a toast when preview fetch fails", async () => {
      const booted = await boot([], (_m, p) =>
        p === "/1/audio" ? { status: 404, json: { message: "not found" } } : { json: LIST },
      );
      dom = booted.dom;
      const { bridge, doc } = booted;
      doc.getElementById("content")!.innerHTML = await bridge.renderSoundboard();
      await bridge.previewSoundboard(1, "/api/v1/soundboard/1/audio", 80);
      const btn1 = doc.querySelector('[data-soundboard-preview="1"]')!;
      expect(btn1.textContent).toBe("▶");
      expect(toast(doc)).toContain("Could not load audio preview");
    });
  });
});
