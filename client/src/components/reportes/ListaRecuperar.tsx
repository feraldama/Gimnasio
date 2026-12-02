import { useEffect, useState } from "react";
import {
  getSociosRecuperar,
  registrarContactoSocio,
  type ContactoSocio,
  type SociosRecuperarResponse,
} from "../../services/reportes.service";
import { enlaceWhatsApp, mensajeRecuperar } from "../../utils/whatsapp";

const ddmmaaaa = (iso: string) => iso.split("-").reverse().join("/");
/** "2026-12-02 14:30" → "02/12 14:30" */
const cuando = (f: string) => `${ddmmaaaa(f.slice(0, 10)).slice(0, 5)} ${f.slice(11, 16)}`;

/**
 * "Socios para recuperar" en pantalla, para contactarlos uno por uno: cada
 * socio con celular tiene un botón que abre WhatsApp con un mensaje sugerido.
 * Al tocarlo queda registrado quién le escribió y cuándo (en la base: lo ve
 * cualquiera que abra la lista), para no escribirle dos veces a la misma
 * persona y para medir cuántos vuelven.
 */
export default function ListaRecuperar({
  diasDesde,
  diasHasta,
}: {
  diasDesde: number;
  diasHasta: number;
}) {
  const [datos, setDatos] = useState<SociosRecuperarResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Contactos registrados en esta sesión (pisan el que vino con la lista).
  const [contactos, setContactos] = useState<Map<number, ContactoSocio>>(new Map());
  const [errorContacto, setErrorContacto] = useState<string | null>(null);

  const registrar = (clienteId: number) => {
    registrarContactoSocio(clienteId)
      .then((c) => {
        setErrorContacto(null);
        if (c) setContactos((prev) => new Map(prev).set(clienteId, c));
      })
      .catch((e: { message?: string }) =>
        setErrorContacto(e?.message || "No se pudo registrar el contacto"),
      );
  };

  useEffect(() => {
    let vigente = true;
    setDatos(null);
    setError(null);
    getSociosRecuperar(diasDesde, diasHasta)
      .then((r) => vigente && setDatos(r))
      .catch(
        (e: { message?: string }) =>
          vigente && setError(e?.message || "Error al obtener la lista"),
      );
    return () => {
      vigente = false;
    };
  }, [diasDesde, diasHasta]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!datos) return <p className="text-sm text-slate-500">Cargando…</p>;
  if (datos.data.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        No hay socios vencidos en ese rango sin renovar.
      </p>
    );
  }

  const { resumen, seguimiento } = datos;
  const contactoDe = (s: { clienteId: number; contacto: ContactoSocio | null }) =>
    contactos.get(s.clienteId) ?? s.contacto;
  const contactados = datos.data.filter((s) => contactoDe(s)).length;
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-600">
        {resumen.total} socios · {resumen.conWhatsapp} con celular para
        WhatsApp · {contactados} contactados
      </p>
      {seguimiento.contactados > 0 && (
        <p className="text-xs text-slate-600">
          Últimos {seguimiento.dias} días: {seguimiento.contactados} contactados,{" "}
          <span className="font-semibold text-slate-800">
            {seguimiento.volvieron} volvieron a pagar ({seguimiento.porcentaje}%)
          </span>
        </p>
      )}
      {errorContacto && <p className="text-xs text-red-600">{errorContacto}</p>}
      <ul className="max-h-[50vh] overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded-md">
        {datos.data.map((s) => {
          const nombre = `${s.nombre} ${s.apellido}`.trim();
          const vencio = ddmmaaaa(s.fechaVencimiento);
          const contacto = contactoDe(s);
          return (
            <li
              key={s.clienteId}
              className="flex items-center gap-3 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-900 truncate">
                  {nombre}
                </p>
                <p className="text-xs text-slate-500">
                  {s.planNombre} · venció {vencio} · hace {s.diasSinPlan}{" "}
                  {s.diasSinPlan === 1 ? "día" : "días"}
                  {s.suscripciones > 1 && ` · ${s.suscripciones} suscripciones`}
                </p>
                {contacto && (
                  <p className="text-xs text-green-800">
                    ✓ Contactado por {contacto.usuarioNombre} el {cuando(contacto.fecha)}
                    {contacto.veces > 1 && ` (${contacto.veces} veces)`}
                  </p>
                )}
              </div>
              {s.whatsapp ? (
                <a
                  href={enlaceWhatsApp(
                    s.whatsapp,
                    mensajeRecuperar({
                      nombre: s.nombre,
                      planNombre: s.planNombre,
                      vencio,
                    }),
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => registrar(s.clienteId)}
                  aria-label={`Escribir por WhatsApp a ${nombre}`}
                  className={`shrink-0 text-xs font-semibold px-3 py-1.5 rounded-md border ${
                    contacto
                      ? "border-slate-300 text-slate-700 bg-white hover:bg-slate-50"
                      : "border-green-700 text-white bg-green-700 hover:bg-green-800"
                  }`}
                >
                  {contacto ? "Escribir otra vez" : "WhatsApp"}
                </a>
              ) : (
                <span className="shrink-0 text-xs text-slate-500">
                  {s.telefono ? `Tel. ${s.telefono}` : "Sin teléfono"}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
