/**
 * A stored picture's identity: `assetId`/`assetExt`, and a poster's and a
 * preview's pair, the reference a host resolves the picture by. content-writer
 * prints it after the picture (`![A loaf](…){assetId=… assetExt=jpg}`), so the
 * reader reads it back, and a section written out and read again is the same
 * section. The image node stays a closed model: any other name is dropped.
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

describe("a stored picture's identity", () => {
  it('is read back as written', () => {
    const { attrs } = image(`![A loaf](/static/asset/dist/${sha}/photo.jpg){assetId=${sha} assetExt=jpg}`)
    expect(attrs).toMatchObject({ src: `/static/asset/dist/${sha}/photo.jpg`, alt: 'A loaf', assetId: sha, assetExt: 'jpg' })
  })

  it('is kept beside any address, which it does not have to match', () => {
    const { attrs } = image(`![A loaf](https://cdn.test/photo.jpg){assetId=${sha} assetExt=jpg}`)
    expect(attrs).toMatchObject({ src: 'https://cdn.test/photo.jpg', assetId: sha, assetExt: 'jpg' })
  })

  it("reads a video's poster pair and a document's preview pair", () => {
    const video = image(`![Tour](/tour.mp4){role=video poster=/tour.jpg posterAssetId=${sha} posterAssetExt=jpg}`)
    expect(video.attrs).toMatchObject({ role: 'video', poster: '/tour.jpg', posterAssetId: sha, posterAssetExt: 'jpg' })
    const doc = image(`![Menu](/menu.pdf){role=pdf preview=/menu.png previewAssetId=${sha} previewAssetExt=png}`)
    expect(doc.attrs).toMatchObject({ role: 'pdf', preview: '/menu.png', previewAssetId: sha, previewAssetExt: 'png' })
  })

  it('names none with a bare flag', () => {
    const { attrs } = image('![A loaf](/photo.jpg){assetId assetExt}')
    expect(attrs).not.toHaveProperty('assetId')
    expect(attrs).not.toHaveProperty('assetExt')
  })

  it('leaves an image with none as it was', () => {
    const { attrs } = image('![A loaf](/photo.jpg)')
    expect(Object.keys(attrs).some((k) => /AssetId|AssetExt|^asset/.test(k))).toBe(false)
  })

  it('keeps the image a closed model: another name is still dropped', () => {
    const { attrs } = image(`![A loaf](/photo.jpg){assetId=${sha} data-x=1}`)
    expect(attrs).toHaveProperty('assetId', sha)
    expect(attrs).not.toHaveProperty('data-x')
  })
})
