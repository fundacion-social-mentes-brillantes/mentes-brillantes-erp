'use client'

import { useRef, useState } from 'react'
import html2canvas from 'html2canvas'
import { ImageDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { fechaEnPalabras } from '@/lib/utils/documento-liquidacion'
import { fechaHoyBogota, formatearFechaEvento } from '@/lib/utils/fechas'
import { escalaParaLienzo, listaInscritos, type FichaEnLista, type InscritoParaLista } from '@/lib/utils/lista-inscritos'

// La lista de inscritos en imagen, para mandarla al equipo por WhatsApp (pedido de Sebastian del 2 dic 2026): en
// orden alfabetico, con la fecha en que se inscribio cada uno y si ya tiene ficha en el ERP, para saber a quien le
// falta. Va con estilos en linea y colores fijos (como el reporte de liquidacion): html2canvas la copia tal cual, sin
// importar la apariencia que tenga puesta quien la descarga.

const C = {
  campo: '#671a3c',
  oro: '#d8b25a',
  rosa: '#ecd3df',
  tinta: '#2c151f',
  gris: '#6b515e',
  linea: '#e4d6dd',
  suave: '#faf5f7',
  verde: '#11764f',
  ambar: '#8b5b0e',
}
const LETRA = 'var(--letra), "Schibsted Grotesk", system-ui, sans-serif'

const FICHA: Record<FichaEnLista, { texto: string; color: string; peso: number }> = {
  tiene: { texto: 'Tiene', color: C.verde, peso: 600 },
  falta: { texto: 'Falta', color: C.ambar, peso: 700 },
  por_asignar: { texto: 'Por asignar', color: C.gris, peso: 500 },
}

export function ListaInscritosImagen({
  tallerNombre,
  tallerFecha,
  filas,
}: {
  tallerNombre: string
  tallerFecha: string | null
  filas: InscritoParaLista[]
}) {
  const documento = useRef<HTMLDivElement>(null)
  const [generando, setGenerando] = useState(false)
  const lista = listaInscritos(filas)
  const hoy = fechaHoyBogota()

  const descargar = async () => {
    if (!documento.current) return
    setGenerando(true)
    try {
      await document.fonts?.ready
      // El logo: si no carga (o tarda mas de 5 s), la imagen sale igual, sin quedarse en «Generando…».
      const logo = documento.current.querySelector('img')
      if (logo && !logo.complete) {
        await new Promise((listo) => {
          logo.addEventListener('load', listo, { once: true })
          logo.addEventListener('error', listo, { once: true })
          setTimeout(listo, 5000)
        })
      }
      const nodo = documento.current
      const escala = escalaParaLienzo(nodo.offsetWidth, nodo.offsetHeight)
      // html2canvas copia la pagina entera y, en Chrome y Safari, espera a que carguen TODAS sus imagenes. Las que no
      // hayan cargado (el logo de la lista o cualquier otra) se dejan por fuera, y si aun asi no termina en 25 s, se
      // avisa en vez de dejar el boton en «Generando…».
      const sinCargar = (el: Element) => el instanceof HTMLImageElement && !(el.complete && el.naturalWidth > 0)
      let reloj: ReturnType<typeof setTimeout> | undefined
      const lienzo = await Promise.race([
        html2canvas(nodo, {
          scale: escala,
          useCORS: true,
          logging: false,
          backgroundColor: '#ffffff',
          imageTimeout: 5000,
          ignoreElements: sinCargar,
        }),
        new Promise<never>((_, falla) => {
          reloj = setTimeout(() => falla(new Error('se demoró demasiado; intenta de nuevo')), 25_000)
        }),
      ]).finally(() => clearTimeout(reloj))
      const png = lienzo.toDataURL('image/png')
      // Si el navegador no pudo pintar la imagen, devuelve «data:,» (vacía): mejor avisar que bajar un archivo vacío.
      if (png.length < 1000) throw new Error('el navegador no pudo armar la imagen; intenta desde un computador')
      const enlace = document.createElement('a')
      enlace.href = png
      enlace.download = `Inscritos_${tallerNombre.replace(/\s+/g, '_')}_${hoy}.png`
      enlace.click()
    } catch (error) {
      console.error('Error al generar la lista de inscritos:', error)
      alert(`No se pudo generar la imagen: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setGenerando(false)
    }
  }

  const celda = { padding: '9px 10px', fontSize: 14, lineHeight: '18px', borderBottom: `1px solid ${C.linea}` } as const

  return (
    <>
      <Button variant="outline" onClick={descargar} disabled={generando || lista.total === 0}>
        <ImageDown className="h-4 w-4" />
        {generando ? 'Generando…' : 'Lista en imagen'}
      </Button>

      {/* Lo que se convierte en imagen. Fuera de pantalla: nunca se ve en la app. */}
      <div className="absolute -left-[9999px] top-0" aria-hidden>
        <div
          ref={documento}
          data-documento
          style={{ width: 760, backgroundColor: '#ffffff', color: C.tinta, fontFamily: LETRA, fontKerning: 'normal' }}
        >
          <div style={{ backgroundColor: C.campo, padding: '26px 40px 24px', display: 'flex', alignItems: 'center', gap: 28 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-documento.png" alt="Gimnasio Emocional Mentes Brillantes" width={128} height={80} style={{ display: 'block', width: 128, height: 80 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: 14, lineHeight: '19px', fontWeight: 500, color: C.rosa }}>Lista de inscritos</p>
              <p style={{ margin: '2px 0 0', fontSize: 24, lineHeight: '29px', fontWeight: 700, color: '#ffffff' }}>{tallerNombre}</p>
              {tallerFecha && (
                <p style={{ margin: '3px 0 0', fontSize: 15, lineHeight: '20px', fontWeight: 600, color: C.oro }}>
                  {formatearFechaEvento(tallerFecha, '', true)}
                </p>
              )}
            </div>
          </div>

          <div style={{ padding: '20px 40px 0', display: 'flex', gap: 32 }}>
            <Cifra valor={lista.total} texto={lista.total === 1 ? 'inscrito' : 'inscritos'} />
            <Cifra valor={lista.conFicha} texto="con ficha en el ERP" color={C.verde} />
            <Cifra valor={lista.sinFicha} texto="sin ficha" color={C.ambar} />
            {lista.porAsignar > 0 && <Cifra valor={lista.porAsignar} texto="por asignar" />}
          </div>

          <div style={{ padding: '16px 40px 0' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: C.gris }}>
                  {['N.º', 'Nombre', 'Edad', 'Se inscribió', 'Ficha'].map((t, i) => (
                    <th
                      key={t}
                      style={{
                        ...celda,
                        fontSize: 12.5,
                        fontWeight: 600,
                        borderBottom: `1.5px solid ${C.tinta}`,
                        textAlign: i === 0 || i === 2 ? 'right' : 'left',
                        width: i === 0 ? 44 : i === 2 ? 56 : i === 3 ? 120 : i === 4 ? 100 : undefined,
                      }}
                    >
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lista.filas.map((f) => (
                  <tr key={f.numero} style={{ backgroundColor: f.numero % 2 === 0 ? C.suave : '#ffffff' }}>
                    <td style={{ ...celda, textAlign: 'right', color: C.gris }}>{f.numero}</td>
                    <td style={{ ...celda, fontWeight: 600 }}>{f.nombre}</td>
                    <td style={{ ...celda, textAlign: 'right', color: C.gris }}>{f.edad ?? ''}</td>
                    <td style={{ ...celda, color: C.gris }}>{f.fecha}</td>
                    <td style={{ ...celda, color: FICHA[f.ficha].color, fontWeight: FICHA[f.ficha].peso }}>{FICHA[f.ficha].texto}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p style={{ margin: 0, padding: '16px 40px 24px', fontSize: 12, lineHeight: '17px', color: C.gris }}>
            En orden alfabético, sin las inscripciones canceladas. «Falta»: todavía no tiene ficha en el ERP. Lista al{' '}
            {fechaEnPalabras(hoy)}.
          </p>
        </div>
      </div>
    </>
  )
}

function Cifra({ valor, texto, color = C.tinta }: { valor: number; texto: string; color?: string }) {
  return (
    <p style={{ margin: 0, fontSize: 14, lineHeight: '20px', color: C.gris }}>
      <span style={{ fontSize: 26, lineHeight: '30px', fontWeight: 700, color, marginRight: 6 }}>{valor}</span>
      {texto}
    </p>
  )
}
