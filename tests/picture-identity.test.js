/**
 * A stored picture's identity: `assetId`/`assetExt`, and a poster's and a preview's pair, the
 * reference a host resolves the picture by. It belongs to the address it stood beside, so it is
 * never read from the text: an author who changes the address and leaves the braces would keep
 * the old picture's identity, and a host would show the old picture. Whoever turns stored content
 * into text keeps the identity beside it (a project's asset map, @uniweb/agent's `/section`), and
 * a body parses the same in every version of the reader.
 */

import { markdownToProseMirror } from '../src/index.js'

const sha = 'a'.repeat(64)

/** The first image node in a document. */
const imageIn = (node) => {
  if (node?.type === 'image') return node
  for (const child of node?.content || []) {
    const found = imageIn(child)
    if (found) return found
  }
  return null
}
const image = (md) => imageIn(markdownToProseMirror(md))
const identityKeys = (attrs) => Object.keys(attrs).filter((k) => /^asset|AssetId$|AssetExt$/.test(k))

describe("a stored picture's identity", () => {
  it('is not read from the text', () => {
    const { attrs } = image(`![A loaf](/static/asset/dist/${sha}/photo.jpg){assetId=${sha} assetExt=jpg}`)
    expect(attrs).toMatchObject({ src: `/static/asset/dist/${sha}/photo.jpg`, alt: 'A loaf' })
    expect(identityKeys(attrs)).toEqual([])
  })

  it('stays behind when an author changes the address and leaves the braces', () => {
    const { attrs } = image(`![A new loaf](https://cdn.test/new-photo.jpg){assetId=${sha} assetExt=jpg}`)
    expect(attrs.src).toBe('https://cdn.test/new-photo.jpg')
    expect(identityKeys(attrs)).toEqual([])
  })

  it("is not read for a video's poster or a document's preview either", () => {
    const video = image(`![Tour](/tour.mp4){role=video poster=/tour.jpg posterAssetId=${sha} posterAssetExt=jpg}`)
    expect(video.attrs).toMatchObject({ role: 'video', poster: '/tour.jpg' })
    expect(identityKeys(video.attrs)).toEqual([])
    const doc = image(`![Menu](/menu.pdf){role=pdf preview=/menu.png previewAssetId=${sha} previewAssetExt=png}`)
    expect(doc.attrs).toMatchObject({ role: 'pdf', preview: '/menu.png' })
    expect(identityKeys(doc.attrs)).toEqual([])
  })

  it('parses a body the same with the braces or without them', () => {
    expect(markdownToProseMirror(`![A loaf](/photo.jpg){assetId=${sha} assetExt=jpg}`)).toEqual(markdownToProseMirror('![A loaf](/photo.jpg)'))
  })
})
