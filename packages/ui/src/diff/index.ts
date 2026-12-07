export { diffLines, diffStats, type DiffRow, type DiffStats } from './diff';
export { buildHunks, hunkStats, type Hunk, type HunkOptions } from './hunks';
export { pairBlock, pairChangedBlock, type BlockPairing } from './pairLines';
export {
  diffSections,
  growExpansion,
  splitPairs,
  type DiffLine,
  type DiffSection,
  type Expansion,
  type SplitPair,
} from './diffSections';
export { inlineDiff, inlineMarks, sideKey, type InlineMarks, type InlineRange } from './inlineDiff';
export { fileDiff } from './fileDiff';
export {
  EMPTY_NAV,
  navModel,
  targetAfter,
  targetBefore,
  targetInRange,
  targetIndex,
  targetLabel,
  viewportTarget,
  type NavAnchor,
  type NavModel,
  type NavTarget,
} from './diffNav';
export { searchDiff, type SearchHit, type SearchOptions } from './searchDiff';
export { fillFullRows } from './fullFile';
export {
  EMPTY_BODY,
  FILE_CHROME,
  FILE_GAP,
  LIST_PAD_BOTTOM,
  LIST_PAD_TOP,
  RAIL_HEIGHT,
  estimateBodyHeight,
  estimateFileHeight,
  fileOffsets,
  fileWindow,
  lowerBound,
  revealWindow,
  type FileWindow,
  type HeightOptions,
} from './fileWindow';
export { GAP_HEIGHT, HUNK_HEIGHT, LINE_HEIGHT, estimateItem, type HeightableItem } from './cardHeights';
export { codeColumns } from './codeColumns';
export { bracketIndex, type BracketChar, type BracketIndex, type BracketPair, type BracketRange, type BracketTarget } from './brackets';
export { bracketLineRanges, bracketOffsetRanges, type BracketLineRange, type BracketRangeOptions } from './bracketRanges';
export { clearCodeSelection, codeSelection, setCodeSelection } from './codeSelection';
