import { useId, useRef, useState } from 'react'
import { sortSizes, type Product, type Variant } from './catalog'

export function useProductSize(variant: Variant) {
  const sizes = sortSizes(variant.skus.map(sku => sku.size))
  const [chosen, setChosen] = useState({ color: '', size: '' })
  const size = chosen.color === variant.color && sizes.includes(chosen.size) ? chosen.size : sizes.length === 1 ? sizes[0] : ''
  const [sizeError, setSizeError] = useState(false)
  const firstSize = useRef<HTMLButtonElement>(null)

  function selectSize(value: string) {
    setChosen({ color: variant.color, size: value })
    setSizeError(false)
  }

  function validateSize() {
    if (size) return true
    setSizeError(true)
    firstSize.current?.focus({ preventScroll: true })
    firstSize.current?.scrollIntoView({ block: 'center' })
    return false
  }

  return { sizes, size, sizeError, firstSize, selectSize, validateSize }
}

export function ProductOptions({ product, variant, selection, onColor, onSizeGuide }: {
  product: Product
  variant: Variant
  selection: ReturnType<typeof useProductSize>
  onColor: (color: string) => void
  onSizeGuide?: () => void
}) {
  const { size, sizes, sizeError, firstSize, selectSize } = selection
  const errorId = useId()

  return <>
    <fieldset className="swatches product-field">
      <legend>Colour <span>{variant.color}</span></legend>
      <div className="flex flex-wrap gap-2.5">
        {product.variants.map(option => <button type="button" className="swatch" key={option.color}
          title={option.color} aria-label={option.color} aria-pressed={variant.color === option.color}
          onClick={() => onColor(option.color)}><span style={{ backgroundColor: option.hex }} /></button>)}
      </div>
    </fieldset>
    <fieldset className="product-field sizes">
      <legend>Size</legend>
      {onSizeGuide && <button type="button" className="text-link size-guide-link" onClick={onSizeGuide}>Size guide</button>}
      <div className="flex flex-wrap gap-2">
        {sizes.map((item, index) => {
          const soldOut = !variant.skus.some(sku => sku.size === item && sku.available)
          return <button key={item} ref={index === 0 ? firstSize : undefined}
          type="button" className="size-button" aria-pressed={size === item}
          data-sold-out={soldOut || undefined}
          aria-describedby={sizeError ? errorId : undefined}
          onClick={() => selectSize(item)}>{item}{soldOut && <span className="sr-only"> · Out of stock</span>}</button>
        })}
      </div>
      {sizeError && <p role="alert" className="form-error" id={errorId}>Choose a size to add this piece to your bag.</p>}
    </fieldset>
  </>
}
