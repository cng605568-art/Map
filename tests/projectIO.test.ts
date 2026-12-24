import type { MultiPolygon, Position } from "geojson";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CAMERA, DEFAULT_FACTIONS, DEFAULT_SETTINGS } from "@/lib/constants";
import {
  exportProjectFile,
  importProjectFile,
  normalizeProject,
  parseProjectFile,
  projectFileName,
} from "@/lib/projectIO";
import { useWarStore } from "@/store/warStore";
import type { Keyframe, ProjectFile, Scene } from "@/types/war";

function square(x: number, y: number, size = 1): MultiPolygon {
  const ring: Position[] = [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y],
  ];
  return { type: "MultiPolygon", coordinates: [[ring]] };
}

function scene(patch: Partial<Scene> = {}): Scene {
  return {
    date: "Sep 1, 1939",
    territories: {},
    casualties: { red: 0, blue: 0 },
    allies: {},
    troops: [],
    stamps: [],
    pip: null,
    ...patch,
  };
}

function keyframe(id: string, frame: Scene): Keyframe {
  return { id, scene: frame, camera: DEFAULT_CAMERA, transitionMs: 2500 };
}

function project(patch: Partial<ProjectFile> = {}): ProjectFile {
  return {
    format: "frontline-studio",
    version: 1,
    name: "Europe 1939",
    savedAt: "2026-01-01T00:00:00.000Z",
    factions: DEFAULT_FACTIONS.map((f) => ({ ...f })),
    scene: scene(),
    camera: DEFAULT_CAMERA,
    keyframes: [],
    settings: DEFAULT_SETTINGS,
    ...patch,
  };
}

/** The same project the way a person or a script would write it: nothing pooled. */
const inline = (value: unknown) => parseProjectFile(JSON.stringify(value));

describe("round trip", () => {
  it("restores everything", () => {
    const first = scene({
      territories: { red: square(0, 0), blue: square(5, 5) },
      casualties: { red: 1200, blue: 3400 },
      allies: { red: [{ id: "flag-it", label: "Italy", code: "it", src: null }] },
      troops: [
        { id: "t1", factionId: "red", position: [1.5, 2.5], value: 249578, rotation: -12, scale: 1.2 },
      ],
      stamps: [{ id: "s1", kind: "aircraft", position: [3, 4], rotation: 90, scale: 1 }],
      pip: { src: "https://example.com/a.jpg", caption: "Warsaw" },
    });
    const original = project({
      scene: first,
      keyframes: [keyframe("k1", first), keyframe("k2", scene({ date: "Oct 6, 1939" }))],
      camera: { center: [20, 52], zoom: 5.5, bearing: 10, pitch: 30 },
      settings: { ...DEFAULT_SETTINGS, projection: "globe", followCamera: false },
    });
    expect(parseProjectFile(exportProjectFile(original))).toEqual(original);
  });

  it("restores uploaded flags and pictures", () => {
    const picture = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ";
    const flag = { id: "own", label: "Free City", code: null, src: "data:image/png;base64,iVBORw0KGgo" };
    const [first, ...others] = project().factions;
    const frame = scene({ allies: { red: [flag] }, pip: { src: picture, caption: "Harbour" } });
    const original = project({
      factions: first ? [{ ...first, flag }, ...others] : [],
      scene: frame,
      keyframes: [
        keyframe("k1", frame),
        keyframe("k2", scene({ pip: { src: picture, caption: "Later" } })),
      ],
    });
    const text = exportProjectFile(original);
    expect(text.split(picture)).toHaveLength(2);
    expect(parseProjectFile(text)).toEqual(original);
  });

  it("stores a polygon once, however many shapes contain it", () => {
    const island = () => square(40.125, 7).coordinates[0] ?? [];
    const withIsland = (x: number): MultiPolygon => ({
      type: "MultiPolygon",
      coordinates: [...square(x, 0).coordinates, island()],
    });
    const original = project({
      scene: scene({ territories: { red: withIsland(0) } }),
      keyframes: [keyframe("k", scene({ territories: { red: withIsland(3) } }))],
    });
    const text = exportProjectFile(original);
    expect(text.split("[40.125,7],[41.125,7]")).toHaveLength(2);
    const result = parseProjectFile(text);
    expect(result).toEqual(original);
    const [a, b] = [result.scene, result.keyframes[0]?.scene].map((s) => s?.territories.red?.coordinates[1]);
    expect(a).toBe(b);
  });

  it("restores shared references", () => {
    const red = square(0, 0);
    const territories = { red, blue: square(5, 5) };
    const a = scene({ territories });
    const b = scene({ territories, casualties: { red: 5, blue: 5 } });
    const c = scene({ territories: { red, blue: square(6, 6) } });
    const result = parseProjectFile(
      exportProjectFile(
        project({ scene: c, keyframes: [keyframe("1", a), keyframe("2", b), keyframe("3", c)] }),
      ),
    );
    const [ka, kb, kc] = result.keyframes;
    expect(result.scene).toBe(kc?.scene);
    expect(ka?.scene).not.toBe(kb?.scene);
    expect(ka?.scene.territories).toBe(kb?.scene.territories);
    expect(kb?.scene.territories.red).toBe(kc?.scene.territories.red);
    expect(kb?.scene.territories.blue).not.toBe(kc?.scene.territories.blue);
  });

  it("stores each shape and embedded image once", () => {
    const red = square(0, 0);
    const src = `data:image/png;base64,${"A".repeat(20_000)}`;
    const frames = Array.from({ length: 20 }, (_, i) =>
      keyframe(`k${i}`, scene({ territories: { red }, pip: { src, caption: `${i}` } })),
    );
    const text = exportProjectFile(project({ keyframes: frames }));
    expect(text.length).toBeLessThan(40_000);
    const result = parseProjectFile(text);
    expect(result.keyframes[19]?.scene.pip).toEqual({ src, caption: "19" });
  });

  it("rounds to five decimals and drops what collapses", () => {
    const tiny = 1e-7;
    const shape: MultiPolygon = {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0.123456789, 0],
            [0.12345678, 0],
            [1, 0],
            [1, 1],
            [0.123456789, 0],
          ],
          [
            [0.5, 0.5],
            [0.5 + tiny, 0.5],
            [0.5, 0.5 + tiny],
            [0.5, 0.5],
          ],
        ],
        [
          [
            [9, 9],
            [9 + tiny, 9],
            [9, 9 + tiny],
            [9, 9],
          ],
        ],
      ],
    };
    const result = parseProjectFile(
      exportProjectFile(project({ scene: scene({ territories: { red: shape } }) })),
    );
    expect(result.scene.territories.red?.coordinates).toEqual([
      [
        [
          [0.12346, 0],
          [1, 0],
          [1, 1],
          [0.12346, 0],
        ],
      ],
    ]);
  });
});

describe("inline files", () => {
  it("accepts Polygon, Feature and null geometry", () => {
    const polygon = { type: "Polygon", coordinates: square(0, 0).coordinates[0] };
    const result = inline({
      ...project(),
      scene: {
        ...scene(),
        territories: {
          red: polygon,
          blue: { type: "Feature", properties: {}, geometry: square(2, 2) },
          purple: null,
        },
      },
    });
    expect(result.scene.territories.red).toEqual(square(0, 0));
    expect(result.scene.territories.blue).toEqual(square(2, 2));
    expect(result.scene.territories.purple).toBeNull();
  });

  it("shares equal shapes and scenes", () => {
    const territories = { red: square(0, 0) };
    const first = scene({ territories });
    const second = scene({ territories, date: "Sep 2, 1939" });
    const result = inline(
      project({ scene: second, keyframes: [keyframe("1", first), keyframe("2", second)] }),
    );
    expect(result.scene).toBe(result.keyframes[1]?.scene);
    expect(result.keyframes[0]?.scene.territories).toBe(result.keyframes[1]?.scene.territories);
  });

  it("winds outlines counter-clockwise and holes clockwise", () => {
    const outer: Position[] = [[0, 0], [9, 0], [9, 9], [0, 9], [0, 0]];
    const hole: Position[] = [[3, 3], [3, 6], [6, 6], [6, 3], [3, 3]];
    const read = (coordinates: Position[][]) => {
      const red = { type: "Polygon", coordinates };
      return inline({ ...project(), scene: { ...scene(), territories: { red } } }).scene.territories.red;
    };
    const expected = read([outer, hole]);
    expect(expected?.coordinates).toEqual([[outer, hole]]);
    expect(read([outer.toReversed(), hole.toReversed()])).toEqual(expected);
    expect(read([outer.toReversed(), hole])).toEqual(expected);
  });

  it("cuts land at the edge of the map instead of squashing it", () => {
    const red = { type: "MultiPolygon", coordinates: square(175, 60, 10).coordinates };
    const read = inline({ ...project(), scene: { ...scene(), territories: { red } } });
    const spans = read.scene.territories.red?.coordinates.map(([outer = []]) => {
      const lngs = outer.map(([lng = NaN]) => lng);
      return [Math.min(...lngs), Math.max(...lngs)];
    });
    expect(spans).toEqual([[175, 180], [-180, -175]]);
  });

  it("closes open rings", () => {
    const open = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] };
    const result = inline({ ...project(), scene: { ...scene(), territories: { red: open } } });
    expect(result.scene.territories.red).toEqual(square(0, 0));
  });

  it("fills in everything optional", () => {
    const result = inline({
      format: "frontline-studio",
      version: 1,
      factions: [{ name: "Reds" }, { id: "b" }],
      scene: { troops: [{ position: [1, 2] }], stamps: [{ kind: "tank", position: [1, 2] }] },
    });
    expect(result.name).toBe("Untitled war");
    expect(result.settings).toEqual(DEFAULT_SETTINGS);
    expect(result.camera).toEqual(DEFAULT_CAMERA);
    expect(result.factions[0]).toMatchObject({ name: "Reds", fill: "#dc2626", hudVisible: true });
    expect(result.factions[0]?.id).toBeTruthy();
    expect(result.factions[1]).toMatchObject({ id: "b", name: "Faction 2" });
    expect(result.scene.troops[0]).toMatchObject({ value: 0, rotation: 0, scale: 1 });
    expect(result.scene.troops[0]?.id).toBeTruthy();
    expect(result.scene.stamps[0]?.id).toBeTruthy();
    expect(result.keyframes).toEqual([]);
  });

  it("uses the first keyframe when there is no scene", () => {
    const { scene: _omitted, ...rest } = project({ keyframes: [keyframe("1", scene())] });
    const result = inline(rest);
    expect(result.scene).toBe(result.keyframes[0]?.scene);
  });
});

describe("untrusted values", () => {
  it("clamps numbers", () => {
    const result = inline(
      project({
        camera: { center: [500, 200], zoom: 99, bearing: 370, pitch: -4 },
        scene: scene({
          casualties: { red: -5, blue: 2e30 },
          troops: [
            { id: "t", factionId: "nobody", position: [190, 95], value: -1, rotation: 200, scale: 90 },
          ],
        }),
        keyframes: [{ ...keyframe("1", scene()), transitionMs: 1 }],
      }),
    );
    expect(result.camera).toEqual({ center: [140, 85], zoom: 22, bearing: 10, pitch: 0 });
    expect(result.scene.casualties).toEqual({ red: 0, blue: Number.MAX_SAFE_INTEGER });
    expect(result.scene.troops[0]).toMatchObject({
      factionId: null,
      position: [-170, 90],
      value: 0,
      rotation: 60,
      scale: 2.5,
    });
    expect(result.keyframes[0]?.transitionMs).toBe(200);
  });

  it.each([
    ["https://example.com/a.png", "https://example.com/a.png"],
    ["http://example.com/a.png", "http://example.com/a.png"],
    ["data:image/png;base64,AAAA", "data:image/png;base64,AAAA"],
    ["javascript:alert(1)", null],
    ["data:text/html,<script>", null],
    ["file:///etc/passwd", null],
    ["blob:https://example.com/1", null],
    ["https://", null],
    [42, null],
  ])("image source %j becomes %j", (src, expected) => {
    const raw = project();
    const factions = [{ ...raw.factions[0], flag: { id: "f", label: "F", code: "de", src } }];
    const result = inline({ ...raw, factions, scene: { ...scene(), pip: { src, caption: "" } } });
    expect(result.factions[0]?.flag.src).toBe(expected);
    expect(result.scene.pip).toEqual(expected && { src: expected, caption: "" });
  });

  it("drops references to unknown factions and unknown stamps", () => {
    const result = inline({
      ...project(),
      scene: {
        ...scene({ territories: { ghost: square(0, 0) }, casualties: { ghost: 5, red: 1 } }),
        stamps: [{ kind: "nuke", position: [0, 0] }],
      },
    });
    expect(result.scene.territories).toEqual({});
    expect(result.scene.casualties).toEqual({ red: 1 });
    expect(result.scene.stamps).toEqual([]);
  });

  it.each(["constructor", "__proto__", "toString"])("replaces the unusable id %s", (id) => {
    // Written as text: an object literal would treat __proto__ as its prototype.
    const text = JSON.stringify({
      ...project(),
      factions: [{ id, name: "Trap" }, { id: "blue", name: "Vassal", overlordId: id }],
      scene: { ...scene(), troops: [{ id, factionId: id, position: [1, 1], value: 5 }], ID: 0 },
    }).replace(
      '"ID":0',
      `"territories":{"${id}":${JSON.stringify(square(0, 0))}},"casualties":{"${id}":12},"allies":{"${id}":[{"code":"it"}]}`,
    );
    const { factions, scene: read } = parseProjectFile(text);
    const safe = factions[0]?.id ?? "";
    expect(safe in Object.prototype).toBe(false);
    expect(factions[1]?.overlordId).toBe(safe);
    expect(Object.keys(read.territories)).toEqual([safe]);
    expect(read.territories[safe]).toEqual(square(0, 0));
    expect(read.casualties).toEqual({ [safe]: 12 });
    expect(read.allies[safe]).toHaveLength(1);
    expect(read.troops[0]).toMatchObject({ factionId: safe, value: 5 });
    expect((read.troops[0]?.id ?? id) in Object.prototype).toBe(false);
  });

  it("breaks overlord loops and missing overlords", () => {
    const [red, blue, purple] = project().factions;
    const result = inline({
      ...project(),
      factions: [
        { ...red, overlordId: "blue" },
        { ...blue, overlordId: "red" },
        { ...purple, overlordId: "ghost" },
      ],
    });
    expect(result.factions.map((f) => f.overlordId)).toEqual([null, "red", null]);
  });

  it("makes repeated ids unique", () => {
    const result = inline(
      project({ keyframes: [keyframe("same", scene()), keyframe("same", scene())] }),
    );
    expect(new Set(result.keyframes.map((k) => k.id)).size).toBe(2);
  });
});

describe("rejects with a readable message", () => {
  const withRed = (red: unknown) => ({ ...project(), scene: { ...scene(), territories: { red } } });

  it.each<[string, string, RegExp]>([
    ["an empty file", "", /empty/],
    ["blank space", " \n", /empty/],
    ["text", "not json", /not a readable project/],
    ["a cut-off file", '{"format":"frontline', /not a readable project/],
    ["other JSON", '{"type":"FeatureCollection"}', /not a Frontline Studio project/],
    ["an array", "[]", /not a Frontline Studio project/],
    ["null", "null", /not a Frontline Studio project/],
    ["a newer version", JSON.stringify({ ...project(), version: 2 }), /newer version/],
    ["no version", JSON.stringify({ ...project(), version: undefined }), /damaged/],
    ["no factions", JSON.stringify({ ...project(), factions: [] }), /no factions/],
    ["a broken scene", JSON.stringify({ ...project(), scene: "x" }), /damaged/],
    ["a broken keyframe", JSON.stringify({ ...project(), keyframes: [null] }), /damaged/],
    [
      "bad points",
      JSON.stringify(withRed({ type: "Polygon", coordinates: [[[0, "1"]]] })),
      /without coordinates/,
    ],
    ["points as territory", JSON.stringify(withRed({ type: "Point" })), /not a polygon/],
    [
      "a missing pool entry",
      JSON.stringify({ ...project(), scene: 3, pools: { scenes: [] } }),
      /missing/,
    ],
  ])("%s", (_name, text, message) => {
    expect(() => parseProjectFile(text)).toThrow(message);
  });
});

describe("normalizeProject", () => {
  it("keeps sharing in object graphs, as the autosave database returns them", () => {
    const shared = scene({ territories: { red: square(0, 0) } });
    const clone = structuredClone(
      project({ scene: shared, keyframes: [keyframe("1", shared), keyframe("2", scene())] }),
    );
    const result = normalizeProject(clone);
    expect(result.scene).toBe(result.keyframes[0]?.scene);
  });
});

describe("projectFileName", () => {
  it.each([
    ["Europe 1939", "Europe-1939.json"],
    ["War: a/b\\c?*", "War-a-b-c.json"],
    ["東方戦線", "東方戦線.json"],
    ["  ", "frontline-project.json"],
    ["../../etc", "etc.json"],
  ])("%s", (name, expected) => {
    expect(projectFileName(name)).toBe(expected);
  });
});

describe("importProjectFile", () => {
  beforeEach(() => useWarStore.getState().newProject());

  it("loads the project and says so", async () => {
    const frame = scene({ territories: { red: square(0, 0) } });
    const text = exportProjectFile(project({ scene: frame, keyframes: [keyframe("k", frame)] }));
    await importProjectFile(new File([text], "war.json"));
    const state = useWarStore.getState();
    expect(state.projectName).toBe("Europe 1939");
    expect(state.activeKeyframeId).toBe("k");
    expect(state.toasts.at(-1)).toMatchObject({ tone: "success", message: "Opened Europe 1939." });
  });

  it("rejects and leaves the current project alone", async () => {
    useWarStore.getState().setProjectName("Mine");
    await expect(importProjectFile(new File(["nope"], "a.json"))).rejects.toThrow(/readable/);
    expect(useWarStore.getState().projectName).toBe("Mine");
  });
});
