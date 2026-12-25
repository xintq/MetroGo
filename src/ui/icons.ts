import {
  CloudRain, CloudSun, Cloud, CloudFog, Snowflake, createElement, TramFront, Route, Map, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Sun, Moon,
  Camera, Volume2, VolumeX, Settings, Pause, Play, MapPin, AudioLines, Megaphone, ArrowRight, Check,
  ArrowRightLeft, X, CircleQuestionMark, Gauge, Lightbulb, ChevronsUp, ChevronsDown, Minus, Plus, Maximize, Minimize,
  RotateCcw, Navigation, LocateFixed, ZoomIn, ZoomOut, Clock3, UsersRound, Star, Trophy, CheckCircle2,
  Trash2, ArrowDown, ArrowUp, CircleStop, Armchair, Sunset, Eye, TowerControl, TrainTrack, PlayCircle,
  Info, Scan, BookOpen, Sparkles, FastForward, SwitchCamera, CircleDot, Crosshair, SlidersHorizontal,
  CircleAlert, ListFilter, MousePointer2, Keyboard, CirclePause, MapPinned, ChevronLast, ArrowLeft, Sailboat,
} from 'lucide'

const icons = {
  CloudRain,CloudSun,Cloud,CloudFog,Snowflake,TramFront,Route,Map,ChevronDown,ChevronUp,ChevronLeft,ChevronRight,Sun,Moon,Camera,Volume2,VolumeX,
  Settings,Pause,Play,MapPin,AudioLines,Megaphone,ArrowRight,Check,ArrowRightLeft,X,CircleQuestionMark,
  Gauge,Lightbulb,ChevronsUp,ChevronsDown,Minus,Plus,Maximize,Minimize,RotateCcw,Navigation,LocateFixed,ZoomIn,
  ZoomOut,Clock3,UsersRound,Star,Trophy,CheckCircle2,Trash2,ArrowDown,ArrowUp,CircleStop,Armchair,Sunset,Eye,
  TowerControl,TrainTrack,PlayCircle,Info,Scan,BookOpen,Sparkles,FastForward,SwitchCamera,CircleDot,Crosshair,
  SlidersHorizontal,CircleAlert,ListFilter,MousePointer2,Keyboard,CirclePause,MapPinned,ChevronLast,ArrowLeft,Sailboat,
}

export type Icon = keyof typeof icons | 'DoorsOpen' | 'DoorsClose' | 'Coast' | 'Cab' | 'Fleet' | 'Auto' | 'Wipers'
const paths = {
  Wipers:'<path d="M2 6Q12 .5 22 6L18.6 17Q12 14.8 5.4 17Z M4.1 12.5Q12 7.6 19.9 12.5 M12 20l5.5-11.3 M9 21h6"/>',
  DoorsOpen:'<path d="M3 20V5a1 1 0 0 1 1-1h6v16H4a1 1 0 0 1-1-1Zm18 0V5a1 1 0 0 0-1-1h-6v16h6a1 1 0 0 0 1-1ZM6 7v4m12-4v4"/>',
  DoorsClose:'<path d="M3 20V5q0-1 1-1h16q1 0 1 1v15zm9 0V4M7 8v4m10-4v4"/>',
  Coast:'<path d="M5 9h14M5 15h14" stroke-width="3"/>',
  Cab:'<rect x="3" y="3" width="18" height="15" rx="4"/><path d="M3 11h18M12 3v8M6 22l3-4m9 4-3-4M7 15h1m8 0h1"/>',
  Fleet:'<rect x="3" y="6" width="13" height="13" rx="3"/><path d="M3 12h13M6 22l2-3m5 3-2-3M7 16h.1m5 0h.1M8 3h9a4 4 0 0 1 4 4v7q0 2-1.6 2.4"/>',
  Auto:'<path d="M4.6 17a9 9 0 1 1 14.8 0M3.3 14.6 4.7 18 8 16.8M20.7 14.6 19.3 18 16 16.8M8.8 14l3.2-7 3.2 7m-5.3-2h4.2M9 21h6"/>',
}
export function icon(name: Icon, size=20) {
  if(Object.hasOwn(paths,name)){
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-linecap="round" stroke-linejoin="round" stroke-width="2" aria-hidden="true">${paths[name as keyof typeof paths]}</svg>`
  }
  return createElement(icons[name as keyof typeof icons],{
    width:size,height:size,'aria-hidden':'true','stroke-width':2.1,
  }).outerHTML
}

export function button(action:string,label:string,glyph:Icon,key='') {
  const hint=key ? `${label}（${key}）` : label
  return `<button type="button" class="icon-key" data-action="${action}" title="${hint}" aria-label="${label}">${icon(glyph,22)}</button>`
}
