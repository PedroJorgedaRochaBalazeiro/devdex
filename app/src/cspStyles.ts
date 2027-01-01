/**
 * O xterm e o CodeMirror criam elementos <style>, e o xterm também atributos style, que a
 * CSP bloqueia. O xterm usa sempre o
 * documento global (a opção documentOverride não chega a todo o lado). Aqui, esses estilos
 * passam por vias que a CSP permite: folhas construídas em JavaScript e propriedades de
 * estilo. Assim não é preciso enfraquecer a CSP.
 */
const createNative = document.createElement.bind(document)

function createStyle(): HTMLElement {
  const sheet = new CSSStyleSheet()
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  const element = createNative('span')
  element.hidden = true
  Object.defineProperty(element, 'textContent', { set: (css: string) => sheet.replaceSync(css) })
  element.remove = () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet)
    Element.prototype.remove.call(element)
  }
  return element
}

document.createElement = (tag: string, options?: ElementCreationOptions): HTMLElement => {
  if (tag === 'style') return createStyle()
  const element = createNative(tag, options)
  if (tag === 'span') {
    element.setAttribute = (name: string, value: string) => {
      if (name === 'style') element.style.cssText = value
      else Element.prototype.setAttribute.call(element, name, value)
    }
  }
  return element
}
