import {
  LinearFilter, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, SRGBColorSpace,
  Texture, Vector2, WebGLRenderer,
} from 'three'

const vertexShader = /* glsl */ `
  uniform vec2 uPointer;
  uniform float uStrength;
  varying vec2 vUv;
  varying float vLight;

  void main() {
    vUv = uv;
    vec2 offset = uv - uPointer;
    float envelope = exp(-dot(offset, offset) * 11.0);
    float edge = smoothstep(0.0, 0.14, min(uv.x, 1.0 - uv.x))
               * smoothstep(0.0, 0.14, min(uv.y, 1.0 - uv.y));
    float fold = sin(offset.x * 16.0 + offset.y * 7.0) * envelope * edge;
    vec2 displacement = vec2(fold * 0.025, fold * -0.019) * uStrength;
    vLight = cos(offset.x * 16.0 + offset.y * 7.0) * envelope * edge * uStrength;
    gl_Position = vec4(position.xy + displacement, 0.0, 1.0);
  }
`

const fragmentShader = /* glsl */ `
  uniform sampler2D uPhoto;
  uniform vec2 uCrop;
  uniform vec2 uCenter;
  varying vec2 vUv;
  varying float vLight;

  void main() {
    vec3 color = texture2D(uPhoto, (vUv - 0.5) * uCrop + uCenter).rgb;
    gl_FragColor = vec4(color * (1.0 + vLight * 0.10), 1.0);
    #include <colorspace_fragment>
  }
`

export function mountSilk(container: HTMLElement, image: ImageBitmap, canvas: HTMLCanvasElement, context: WebGL2RenderingContext) {
  let renderer: WebGLRenderer
  try {
    renderer = new WebGLRenderer({ canvas, context, alpha: false, antialias: false })
  } catch {
    image.close()
    return
  }

  const texture = new Texture(image)
  texture.colorSpace = SRGBColorSpace
  texture.flipY = false
  texture.minFilter = LinearFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true

  const geometry = new PlaneGeometry(2, 2, 72, 48)
  const uniforms = {
    uPhoto: { value: texture },
    uCrop: { value: new Vector2(1, 1) },
    uCenter: { value: new Vector2(0.5, 0.5) },
    uPointer: { value: new Vector2(0.5, 0.5) },
    uStrength: { value: 0 },
  }
  const material = new ShaderMaterial({ uniforms, vertexShader, fragmentShader })
  const scene = new Scene()
  const mesh = new Mesh(geometry, material)
  mesh.frustumCulled = false
  scene.add(mesh)
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 2)
  camera.position.z = 1

  const target = new Vector2(0.5, 0.5)
  let strength = 0
  let frame = 0
  let previous = 0
  let lost = false
  let visible = true

  function draw() {
    renderer.render(scene, camera)
  }

  function animate(time: number) {
    frame = 0
    if (lost || !visible) return
    const elapsed = previous ? Math.min(time - previous, 45) : 16.7
    const ease = 1 - Math.exp(-elapsed / 140)
    previous = time
    const pointer = uniforms.uPointer.value
    pointer.lerp(target, ease)
    uniforms.uStrength.value += (strength - uniforms.uStrength.value) * ease
    const unsettled = pointer.distanceToSquared(target) > 0.00004 || Math.abs(strength - uniforms.uStrength.value) > 0.005
    if (!unsettled) {
      pointer.copy(target)
      uniforms.uStrength.value = strength
      previous = 0
    }
    draw()
    if (unsettled) frame = requestAnimationFrame(animate)
  }

  function requestFrame() {
    if (!frame && visible && !lost) frame = requestAnimationFrame(animate)
  }

  function move(event: PointerEvent) {
    if (event.pointerType === 'touch') return
    const rect = container.getBoundingClientRect()
    target.set(
      Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / rect.height)),
    )
    strength = 1
    requestFrame()
  }

  function leave() {
    strength = 0
    requestFrame()
  }

  function resize() {
    if (lost || !container.clientWidth || !container.clientHeight) return
    const ratio = container.clientWidth / container.clientHeight
    const imageRatio = image.width / image.height
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
    renderer.setSize(container.clientWidth, container.clientHeight, false)
    const visibleWidth = Math.min(ratio / imageRatio, 1)
    const visibleHeight = Math.min(imageRatio / ratio, 1)
    const style = getComputedStyle(container)
    const positionX = (parseFloat(style.getPropertyValue('--image-x')) || 50) / 100
    const positionY = (parseFloat(style.getPropertyValue('--image-y')) || 50) / 100
    uniforms.uCrop.value.set(visibleWidth, visibleHeight)
    uniforms.uCenter.value.set(visibleWidth / 2 + (1 - visibleWidth) * positionX,
      visibleHeight / 2 + (1 - visibleHeight) * (1 - positionY))
    draw()
  }

  function handleContextLoss(event: Event) {
    event.preventDefault()
    lost = true
    canvas.removeAttribute('data-ready')
    cancelAnimationFrame(frame)
    frame = 0
  }

  function handleContextRestore() {
    lost = false
    resize()
    requestFrame()
    canvas.dataset.ready = ''
  }

  const sizeObserver = new ResizeObserver(resize)
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    if (visible) requestFrame()
    else leave()
  })
  canvas.addEventListener('webglcontextlost', handleContextLoss)
  canvas.addEventListener('webglcontextrestored', handleContextRestore)
  container.addEventListener('pointermove', move, { passive: true })
  container.addEventListener('pointerleave', leave)
  sizeObserver.observe(container)
  intersection.observe(container)
  resize()
  canvas.dataset.ready = ''

  return () => {
    sizeObserver.disconnect()
    intersection.disconnect()
    container.removeEventListener('pointermove', move)
    container.removeEventListener('pointerleave', leave)
    canvas.removeEventListener('webglcontextlost', handleContextLoss)
    canvas.removeEventListener('webglcontextrestored', handleContextRestore)
    cancelAnimationFrame(frame)
    canvas.removeAttribute('data-ready')
    geometry.dispose()
    material.dispose()
    texture.dispose()
    image.close()
    renderer.dispose()
  }
}
