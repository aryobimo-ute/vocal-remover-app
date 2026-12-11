export const PITCH_WINDOW = 2048;
export const PITCH_LATENCY_SAMPLES = PITCH_WINDOW / 2;

export const PITCH_WORKLET_SRC = `
class PitchShifterProc extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "pitch", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" }];
  }
  constructor() {
    super();
    this.W = ${PITCH_WINDOW};
    this.N = 8192;
    this.mask = this.N - 1;
    this.bufs = [new Float32Array(this.N), new Float32Array(this.N)];
    this.wp = 0;
    this.d = 0;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const nCh = Math.min(output.length, 2);
    const len = output[0].length;
    const r = parameters.pitch[0];
    const W = this.W;
    const N = this.N;
    const mask = this.mask;
    const bufs = this.bufs;
    const step = 1 - r;
    let wp = this.wp;
    let d = this.d;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < nCh; c++) {
        const src = input && input.length ? (input[c] || input[0]) : null;
        bufs[c][wp] = src ? src[i] : 0;
      }
      let d2 = d + W * 0.5;
      if (d2 >= W) d2 -= W;
      const s1 = Math.sin(Math.PI * (d / W));
      const s2 = Math.sin(Math.PI * (d2 / W));
      const g1 = s1 * s1;
      const g2 = s2 * s2;
      const p1 = wp - d + N;
      const p2 = wp - d2 + N;
      const i1 = Math.floor(p1);
      const i2 = Math.floor(p2);
      const f1 = p1 - i1;
      const f2 = p2 - i2;
      for (let c = 0; c < nCh; c++) {
        const b = bufs[c];
        const a1 = b[i1 & mask];
        const a2 = b[(i1 + 1) & mask];
        const c1 = b[i2 & mask];
        const c2 = b[(i2 + 1) & mask];
        output[c][i] = (a1 + (a2 - a1) * f1) * g1 + (c1 + (c2 - c1) * f2) * g2;
      }
      wp = (wp + 1) & mask;
      d += step;
      if (d < 0) d += W;
      else if (d >= W) d -= W;
    }
    this.wp = wp;
    this.d = d;
    return true;
  }
}
registerProcessor("pitch-shifter-proc", PitchShifterProc);
`;

type PitchProcLike = {
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: { pitch: number[] },
  ): boolean;
};

export type PitchNodeInfo = {
  node: AudioNode;
  latencySamples: number;
  mode: "worklet" | "compat";
};

function createPitchCompatNode(
  ctx: BaseAudioContext,
  semitones: number,
): PitchNodeInfo | null {
  if (typeof ctx.createScriptProcessor !== "function") return null;
  try {
    const holder: { ctor: (new () => PitchProcLike) | null } = { ctor: null };
    const factory = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      PITCH_WORKLET_SRC,
    );
    factory(class {}, (_name: string, ctor: new () => PitchProcLike) => {
      holder.ctor = ctor;
    });
    const Ctor = holder.ctor;
    if (!Ctor) return null;

    const proc = new Ctor();
    const params = { pitch: [Math.pow(2, semitones / 12)] };
    const bufferSize = 4096;
    const node = ctx.createScriptProcessor(bufferSize, 2, 2);
    node.onaudioprocess = (e: AudioProcessingEvent) => {
      const inp = e.inputBuffer;
      const out = e.outputBuffer;
      const inCh = [
        inp.getChannelData(0),
        inp.getChannelData(Math.min(1, inp.numberOfChannels - 1)),
      ];
      const outCh = [
        out.getChannelData(0),
        out.getChannelData(Math.min(1, out.numberOfChannels - 1)),
      ];
      proc.process([inCh], [outCh], params);
    };
    return {
      node,
      latencySamples: PITCH_LATENCY_SAMPLES + bufferSize,
      mode: "compat",
    };
  } catch {
    return null;
  }
}

export async function createPitchNode(
  ctx: BaseAudioContext,
  semitones: number,
): Promise<PitchNodeInfo | null> {
  if (ctx.audioWorklet) {
    try {
      const url = URL.createObjectURL(
        new Blob([PITCH_WORKLET_SRC], { type: "application/javascript" }),
      );
      try {
        await ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const node = new AudioWorkletNode(ctx, "pitch-shifter-proc", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
      });
      const param = node.parameters.get("pitch");
      if (param) param.value = Math.pow(2, semitones / 12);
      return { node, latencySamples: PITCH_LATENCY_SAMPLES, mode: "worklet" };
    } catch {
      // fallback ke compat
    }
  }
  return createPitchCompatNode(ctx, semitones);
}

export function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1;
  const bitDepth = 16;
  const numSamples = buffer.length;
  const blockAlign = (numChannels * bitDepth) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  const channelData = Array.from({ length: numChannels }, (_, ch) =>
    buffer.getChannelData(ch),
  );
  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channelData[ch][i]));
      view.setInt16(
        offset,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true,
      );
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}
