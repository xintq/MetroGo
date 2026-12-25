import { dataset } from '../data/service'

export type CueKind = 'next'|'arrival'
export type Cue = [number, number, number?]
export interface Recording {
  author:string
  video:string
  title:string
  next:Record<string,Cue>
  arrival:Record<string,Cue>
  long?:Record<string,Cue>
  sources?: {author:string;video:string;title:string}[]
}

export const catalog = await dataset<Record<string,Recording>>('announcements')
