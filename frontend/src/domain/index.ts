import * as profile from './profile'
import * as bundle from './bundle'
import * as chunk from './chunk'
import * as waterfall from './waterfall'
import * as scriptcost from './scriptcost'
import * as layout from './layout'
import * as paint from './paint'
import * as cache from './cache'
import * as prefetch from './prefetch'
import * as font from './font'
import * as image from './image'
import * as thirdparty from './thirdparty'
import * as dom from './dom'
import * as lazy from './lazy'
import * as tree from './tree'
import * as report from './report'
import * as baseline from './baseline'
import * as compare from './compare'
import * as recheck from './recheck'

const DOMAINS = {
  profile,
  bundle,
  chunk,
  waterfall,
  scriptcost,
  layout,
  paint,
  cache,
  prefetch,
  font,
  image,
  thirdparty,
  dom,
  lazy,
  tree,
  report,
  baseline,
  compare,
  recheck,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
