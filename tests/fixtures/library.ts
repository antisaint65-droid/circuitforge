/** Small files in the shape real tools write them. Test data only; nothing in the app imports this. */

const effects = '(effects (font (size 1.27 1.27)))';
const kicadPin = (type: string, look: string, at: string, name: string, number: string, more = '') => `(pin ${type} ${look} (at ${at}) (length 2.54) ${more} (name "${name}" ${effects}) (number "${number}" ${effects}))`;

/** The pinout of TI's SN74HC00 (SCLS181H, table 5-1), a child that extends it, a power label and a stacked pin. */
export const KICAD_SYMBOLS = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor")
  (symbol "HC00" (pin_names (offset 1.016)) (exclude_from_sim no) (in_bom yes) (on_board yes)
    (property "Reference" "U" (at 0 1.27 0) ${effects})
    (property "Value" "HC00" (at 0 -1.27 0) ${effects})
    (property "Footprint" "Package_SO:SOIC-14" (at 0 0 0) (hide yes) ${effects})
    (property "Datasheet" "https://www.ti.com/lit/ds/symlink/sn74hc00.pdf" (at 0 0 0) (hide yes) ${effects})
    (property "Description" "Quad NAND" (at 0 0 0) (hide yes) ${effects})
    (property "ki_keywords" "nand gate" (at 0 0 0) (hide yes) ${effects})
    (property "MPN" "SN74HC00D" (at 0 0 0) (hide yes) ${effects})
    (property "Manufacturer" "Texas Instruments" (at 0 0 0) (hide yes) ${effects})
    (property "Shelf" "B12" (at 0 0 0) (hide yes) ${effects})
    ${[[1, 1, 2, 3], [2, 4, 5, 6], [3, 9, 10, 8], [4, 12, 13, 11]]
      .map(
        ([u, a, b, y]) => `(symbol "HC00_${u}_1"
      (arc (start 0 -3.81) (mid 3.81 0) (end 0 3.81) (stroke (width 0.254) (type default)) (fill (type background)))
      (polyline (pts (xy 0 3.81) (xy -3.81 3.81) (xy -3.81 -3.81) (xy 0 -3.81)) (stroke (width 0.254) (type default)) (fill (type background)))
      ${kicadPin('input', 'line', '-7.62 2.54 0', `${u}A`, String(a))}
      ${kicadPin('input', 'line', '-7.62 -2.54 0', `${u}B`, String(b))}
      ${kicadPin('output', 'inverted', '7.62 0 180', `${u}Y`, String(y))})`,
      )
      .join('\n')}
    (symbol "HC00_5_1" (rectangle (start -5.08 5.08) (end 5.08 -5.08) (stroke (width 0.254) (type default)) (fill (type background)))
      ${kicadPin('power_in', 'line', '0 7.62 270', 'VCC', '14')}
      ${kicadPin('power_in', 'line', '0 -7.62 90', 'GND', '7')}))
  (symbol "HCT00" (extends "HC00") (property "Reference" "U" (at 0 0 0) ${effects}) (property "Value" "HCT00" (at 0 0 0) ${effects}))
  (symbol "+5V" (power) (property "Reference" "#PWR" (at 0 0 0) ${effects}) (symbol "+5V_0_1" ${kicadPin('power_in', 'line', '0 0 90', '~', '1')}))
  (symbol "TAB" (property "Reference" "Q" (at 0 0 0) ${effects}) (symbol "TAB_1_1"
    ${kicadPin('open_collector', 'line', '-5.08 0 0', '~{RESET}', '1', '(hide yes) (alternate "SDA" bidirectional line)')}
    ${kicadPin('passive', 'line', '5.08 0 180', 'C', '[2,4]')}
    (bezier (pts (xy 0 0) (xy 1 1)))))
)`;

const smd = (n: number, x: number, y: number) => `(pad "${n}" smd roundrect (at ${x} ${y}) (size 1.55 0.6) (layers "F.Cu" "F.Mask" "F.Paste") (roundrect_rratio 0.25))`;
export const KICAD_FOOTPRINT = `(footprint "SOIC-14" (version 20241229) (generator "pcbnew") (layer "F.Cu") (descr "14 pins") (attr smd)
  (property "Reference" "REF**" (at 0 -5 0) (layer "F.SilkS") ${effects})
  (fp_line (start -2 -4.4) (end 2 -4.4) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
  (fp_rect (start -3.7 -4.6) (end 3.7 4.6) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd"))
  (fp_text user "\${REFERENCE}" (at 0 0 0) (layer "F.Fab") ${effects})
  (fp_line (start 0 0) (end 1 1) (stroke (width 0.1) (type solid)) (layer "Dwgs.User"))
  ${Array.from({ length: 7 }, (_, i) => smd(i + 1, -2.7, -3.81 + i * 1.27)).join('\n')}
  ${Array.from({ length: 7 }, (_, i) => smd(i + 8, 2.7, 3.81 - i * 1.27)).join('\n')}
  (model "\${KICAD8_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-14.step" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))
)`;

/** One triangle pair as a GLB: 4 mm by 2 mm in plan, 1 mm high. */
export function makeGlb(change: (json: Record<string, unknown>) => void = () => {}, points = [0, 0, 0, 0.004, 0, 0, 0.004, 0.001, 0.002, 0, 0, 0.002]): Uint8Array {
  const body = new ArrayBuffer(points.length * 4 + 12);
  new Float32Array(body, 0, points.length).set(points);
  new Uint16Array(body, points.length * 4, 6).set([0, 1, 2, 0, 2, 3]);
  const json: Record<string, unknown> = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: points.length / 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: points.length * 4 },
      { buffer: 0, byteOffset: points.length * 4, byteLength: 12 },
    ],
    buffers: [{ byteLength: body.byteLength }],
  };
  change(json);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + body.byteLength);
  const view = new DataView(out.buffer);
  const words: [number, number][] = [[0, 0x46546c67], [4, 2], [8, out.length], [12, jsonLength], [16, 0x4e4f534a], [20 + jsonLength, body.byteLength], [24 + jsonLength, 0x004e4942]];
  for (const [at, value] of words) view.setUint32(at, value, true);
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(text, 20);
  out.set(new Uint8Array(body), 28 + jsonLength);
  return out;
}
