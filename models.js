// 手表型号：同一 id 视为同型号（含该机的多个 deviceSource）。
// deviceSource 来自官方设备表 + Ring Reader app.json。

export const MODELS = [
  { id: 'gtr4', name: 'Amazfit GTR 4', sources: [7930112, 7930113, 7864577] },
  { id: 'balance', name: 'Amazfit Balance', sources: [8519936, 8519937, 8519939] },
  { id: 'balance2', name: 'Amazfit Balance 2', sources: [9568512, 9568513, 9568515] },
  { id: 'balance2xt', name: 'Amazfit Balance 2 XT', sources: [10486016, 10486017, 10486019] },
  { id: 'balance3', name: 'Amazfit Balance 3', sources: [11141376, 11141377, 11141379] },
  { id: 'balance3ti', name: 'Amazfit Balance 3 Ti', sources: [11145472, 11145473, 11145475] },
  { id: 'balanceultra', name: 'Amazfit Balance Ultra', sources: [11075840, 11075841, 11092224, 11092225] },
  { id: 'trex3', name: 'Amazfit T-Rex 3', sources: [8716544, 8716545, 8716547] },
  { id: 'trex3pro', name: 'Amazfit T-Rex 3 Pro (48mm)', sources: [10551552, 10551553, 10551555] },
  { id: 'trex3pro44', name: 'Amazfit T-Rex 3 Pro (44mm)', sources: [10682624, 10682625, 10682627] },
  { id: 'trexultra', name: 'Amazfit T-Rex Ultra', sources: [6553856, 6553857] },
  { id: 'trexultra2', name: 'Amazfit T-Rex Ultra 2', sources: [10879232, 10879233, 10879235] },
  { id: 'trex2', name: 'Amazfit T-Rex 2', sources: [418, 419] },
  { id: 'cheetahpro', name: 'Amazfit Cheetah Pro', sources: [8126720, 8126721, 8126727] },
  { id: 'cheetahpro2', name: 'Amazfit Cheetah Pro 2', sources: [11010304, 11010305, 11010307] },
  { id: 'cheetah2ultra', name: 'Amazfit Cheetah 2 Ultra', sources: [9978112, 9978113, 9961728, 9961729] },
  { id: 'cheetahround', name: 'Amazfit Cheetah (Round)', sources: [8192256, 8192257] },
  { id: 'active2', name: 'Amazfit Active 2 (Round)', sources: [8913152, 8913153, 8913155, 8913159, 10092800, 10092801, 10092803, 10092807, 10617091] },
  { id: 'activemax', name: 'Amazfit Active Max', sources: [10813697, 10813699] },
  { id: 'active3', name: 'Amazfit Active 3', sources: [10944768, 10944769, 10944771, 10948867] },
  { id: 'falcon', name: 'Amazfit Falcon', sources: [414, 415] }
]

const BY_ID = Object.fromEntries(MODELS.map(m => [m.id, m]))
const BY_SOURCE = new Map()
for (const m of MODELS) {
  for (const s of m.sources) BY_SOURCE.set(Number(s), m)
}

export function publicModels() {
  return MODELS.map(m => ({ id: m.id, name: m.name }))
}

export function resolveModel(input) {
  const raw = String(input == null ? '' : input).trim()
  if (!raw) return null
  if (BY_ID[raw]) return BY_ID[raw]
  if (/^\d+$/.test(raw)) return BY_SOURCE.get(Number(raw)) || null
  const lower = raw.toLowerCase()
  return MODELS.find(m => m.name.toLowerCase() === lower || m.id.toLowerCase() === lower) || null
}
