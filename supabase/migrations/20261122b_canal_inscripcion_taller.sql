-- Por cuál enlace de la invitación se inscribió cada persona (pedido de la hermana de Sebastián, con su sí, el
-- 22 nov 2026). La Cena de la Gratitud tiene dos enlaces del mismo taller y con la misma lista de inscritos:
--   redes:     /gratitud-2026/entradas/, gente de afuera que paga de una vez (Wompi o Bre-B);
--   fundacion: /gratitud-2026/inscripcion/, el de siempre, sin botones de pago (se arregla por WhatsApp, por partes).
-- Opcional: las inscripciones de antes, las del equipo y las de la puerta quedan sin canal.

alter table public.taller_inscripciones
  add column if not exists canal text;

alter table public.taller_inscripciones drop constraint if exists taller_inscripciones_canal_valido;
alter table public.taller_inscripciones
  add constraint taller_inscripciones_canal_valido check (canal is null or canal in ('redes', 'fundacion'));

comment on column public.taller_inscripciones.canal is
  'Enlace de la invitación por el que se inscribió: redes (redes sociales, paga de una vez) o fundacion (el de siempre). Null: sin dato.';
