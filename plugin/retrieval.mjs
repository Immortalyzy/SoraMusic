import fs from 'node:fs'
import { norm } from './recordings.mjs'
const chars = new Map(
  fs
    .readFileSync(new URL('./providers/opencc/TSCharacters.txt', import.meta.url), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(/\s+/)),
)
// Only for recall and ranking. Never a recording identity or an artist alias.
export const fold = (s) => norm(s).replace(/[^\x00-\x7f]/gu, (c) => chars.get(c) || c)
