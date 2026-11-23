'use client'

import { useState } from 'react'
import { CircleAlert, DoorOpen, Wallet } from 'lucide-react'
import type { LlegadaRegistrada } from '@/lib/operaciones/talleres'
import { fechaHoyBogota } from '@/lib/utils/fechas'
import { pesos } from '@/lib/utils/pesos'
import { registrarLlegadaQrAction } from './actions'
import { FormularioPago } from './[id]/formularios'

// Lo que sale en la puerta cuando quien muestra su QR todavia debe (pedido de Sebastian del 23 nov 2026). La
// llegada NO se marca sola: el equipo registra el pago (lo cobra ahi mismo, o ya pago y falta anotarlo) o la deja
// entrar igual, a proposito y confirmandolo. Lo usan el lector de la puerta y la pagina que abre la camara del
// celular.

export function AvisoDebe({
  tallerId,
  inscripcionId,
  codigo,
  nombre,
  pendiente,
  canal,
  alEntrar,
  alSaltar,
}: {
  tallerId: string
  inscripcionId: string
  /** Lo que traia el QR (o el codigo): con eso se vuelve a pedir la llegada. */
  codigo: string
  nombre: string
  pendiente: number
  canal: string | null
  alEntrar: (llegada: LlegadaRegistrada) => void
  /** Sin esto no sale «No entra por ahora». */
  alSaltar?: () => void
}) {
  const [modo, setModo] = useState<'opciones' | 'cobrar' | 'confirmar'>('opciones')
  const [falta, setFalta] = useState(pendiente)
  const [enviando, setEnviando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const entrar = async (aunqueDeba: boolean) => {
    setEnviando(true)
    setError(null)
    try {
      const r = await registrarLlegadaQrAction(tallerId, codigo, { aunqueDeba })
      if (!r.llegada) return setError(r.error ?? 'No se pudo registrar la llegada.')
      // Pagó solo una parte: sigue debiendo y vuelve a las opciones con lo que falta.
      if (r.llegada.estado === 'debe') {
        setFalta(r.llegada.pendiente)
        setModo('opciones')
        return
      }
      alEntrar(r.llegada)
    } catch {
      setError('Sin conexión: no se registró. Vuelve a intentarlo.')
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="space-y-3" role="alert">
      <div className="rounded-xl bg-rojo px-4 py-3 text-panel">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <CircleAlert className="h-5 w-5 shrink-0" aria-hidden />
          No ha pagado todo: la llegada no se marcó
        </p>
        <p className="cifra mt-1 text-3xl font-black leading-none sm:text-4xl">DEBE {pesos(falta)}</p>
      </div>
      <div>
        <p className="text-xl font-bold leading-tight text-tinta">{nombre}</p>
        {canal === 'redes' && (
          <p className="mt-1 text-sm font-semibold text-rojo">
            Se inscribió por redes sociales: debía pagar antes de recibir su QR.
          </p>
        )}
      </div>

      {error && <p className="rounded-xl border border-rojo/30 bg-rojo/10 px-3 py-2 text-sm font-medium text-rojo">{error}</p>}

      {modo === 'opciones' && (
        <div className="grid gap-2">
          <button
            type="button"
            onClick={() => setModo('cobrar')}
            disabled={enviando}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-acento px-4 font-semibold text-sobre-acento disabled:opacity-60"
          >
            <Wallet className="h-5 w-5" aria-hidden />
            Cobrar en la puerta / ya pagó
          </button>
          <button
            type="button"
            onClick={() => setModo('confirmar')}
            disabled={enviando}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-linea bg-panel px-4 font-semibold text-tinta disabled:opacity-60"
          >
            <DoorOpen className="h-5 w-5" aria-hidden />
            Dejarla entrar igual
          </button>
          {alSaltar && (
            <button type="button" onClick={alSaltar} disabled={enviando} className="py-1 text-sm text-gris underline underline-offset-4">
              No entra por ahora
            </button>
          )}
        </div>
      )}

      {modo === 'cobrar' && (
        <div className="rounded-xl border border-linea bg-panel p-3">
          <p className="mb-2 text-sm text-gris">
            Anota lo que pagó (aquí en efectivo, o lo que ya transfirió y no estaba registrado). Al guardar, entra.
          </p>
          <FormularioPago
            tallerId={tallerId}
            inscripcionId={inscripcionId}
            pendiente={falta}
            hoy={fechaHoyBogota()}
            alTerminar={() => void entrar(false)}
            alCancelar={() => setModo('opciones')}
          />
        </div>
      )}

      {modo === 'confirmar' && (
        <div className="space-y-2 rounded-xl border border-rojo/30 bg-rojo/10 p-3">
          <p className="text-sm font-semibold text-tinta">
            ¿Dejar entrar a {nombre} debiendo {pesos(falta)}? La deuda sigue en la lista de inscritos.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void entrar(true)}
              disabled={enviando}
              className="h-11 rounded-xl bg-rojo px-3 text-sm font-semibold text-panel disabled:opacity-60"
            >
              {enviando ? 'Registrando…' : 'Sí, que entre'}
            </button>
            <button
              type="button"
              onClick={() => setModo('opciones')}
              disabled={enviando}
              className="h-11 rounded-xl border border-linea bg-panel px-3 text-sm font-semibold text-tinta"
            >
              Volver
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
