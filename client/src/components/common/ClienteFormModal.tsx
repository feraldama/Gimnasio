import { useEffect, useState, useRef } from "react";
import ActionButton from "./Button/ActionButton";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useAuth } from "../../contexts/useAuth";
import { calcularDV } from "../../utils/rucDv";
import { todayLocalISO } from "../../utils/utils";
import {
  EDAD_MAX,
  EDAD_MIN,
  fechaNacimientoParaInput,
  sexoParaSelect,
  validarDatosSocio,
  type ErroresDatosSocio,
} from "../../utils/datosCliente";

export interface Cliente {
  id?: string | number;
  ClienteId?: string | number;
  ClienteRUC: string;
  ClienteDV?: string;
  ClienteNombre: string;
  ClienteApellido: string;
  ClienteDireccion: string;
  ClienteTelefono: string;
  ClienteTipo: string;
  ClienteFechaNacimiento?: string | null;
  /** "F", "M" o "" (en la base va en minúscula). */
  ClienteSexo?: string;
  UsuarioId: string;
  [key: string]: unknown;
}

interface ClienteFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentCliente?: Cliente | null;
  onSubmit: (formData: Cliente) => void;
  currentUserId?: string;
  /**
   * Alta de un socio del gimnasio: sexo y fecha de nacimiento son
   * obligatorios (alimentan el reporte "Perfil de los socios"). En el resto
   * (pantalla Clientes, cancha, cantina) se muestran pero son opcionales.
   */
  esSocio?: boolean;
}

export default function ClienteFormModal({
  isOpen,
  onClose,
  currentCliente,
  onSubmit,
  currentUserId,
  esSocio = false,
}: ClienteFormModalProps) {
  const [formData, setFormData] = useState<Cliente>({
    ClienteRUC: "",
    ClienteNombre: "",
    ClienteApellido: "",
    ClienteDireccion: "",
    ClienteTelefono: "",
    ClienteTipo: "MI",
    ClienteFechaNacimiento: "",
    ClienteSexo: "",
    UsuarioId: "",
  });
  const [errores, setErrores] = useState<ErroresDatosSocio>({});

  const { user } = useAuth();

  useEffect(() => {
    setErrores({});
    if (currentCliente) {
      setFormData({
        ...currentCliente,
        ClienteFechaNacimiento: fechaNacimientoParaInput(
          currentCliente.ClienteFechaNacimiento
        ),
        ClienteSexo: sexoParaSelect(currentCliente.ClienteSexo),
      });
    } else {
      const userId = currentUserId || (user?.id ? String(user.id).trim() : "");
      setFormData({
        ClienteRUC: "",
        ClienteNombre: "",
        ClienteApellido: "",
        ClienteDireccion: "",
        ClienteTelefono: "",
        ClienteTipo: "MI",
        ClienteFechaNacimiento: "",
        ClienteSexo: "",
        UsuarioId: userId,
      });
    }
  }, [currentCliente, currentUserId, user]);

  const handleInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>
  ) => {
    const { name, value } = e.target;
    if (name === "ClienteSexo" || name === "ClienteFechaNacimiento") {
      setErrores((prev) => ({ ...prev, [name]: undefined }));
    }
    setFormData((prev) => ({
      ...prev,
      [name]:
        name === "ClienteNombre" || name === "ClienteApellido"
          ? value.toUpperCase()
          : value,
    }));
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const encontrados = validarDatosSocio({
      sexo: formData.ClienteSexo || "",
      nacimiento: (formData.ClienteFechaNacimiento as string) || "",
      obligatorios: esSocio,
      // Una fecha vieja que no se tocó no se valida (ver utils/datosCliente).
      fechaOriginal: currentCliente
        ? fechaNacimientoParaInput(currentCliente.ClienteFechaNacimiento)
        : undefined,
      hoy: todayLocalISO(),
    });
    setErrores(encontrados);
    if (Object.keys(encontrados).length > 0) {
      const campo = encontrados.ClienteSexo
        ? "ClienteSexo"
        : "ClienteFechaNacimiento";
      document.getElementById(campo)?.focus();
      return;
    }
    onSubmit(formData);
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  // Cerrar con Escape (ruta de escape por teclado).
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  // Atrapar el foco dentro del modal mientras está abierto.
  const dialogRef = useRef<HTMLFormElement>(null);
  useFocusTrap(isOpen, dialogRef);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      onClick={handleBackdropClick}
    >
      <div className="absolute inset-0 bg-black opacity-50" />
      <div className="relative w-full max-w-2xl max-h-full z-10">
        <form
          ref={dialogRef}
          tabIndex={-1}
          onSubmit={handleSubmit}
          role="dialog"
          aria-modal="true"
          aria-labelledby="cliente-form-modal-title"
          className="relative bg-white rounded-lg shadow max-h-[90vh] overflow-y-auto"
        >
          <div className="flex items-start justify-between p-4 border-b rounded-t">
            <h3
              id="cliente-form-modal-title"
              className="text-xl font-semibold text-gray-900"
            >
              {currentCliente
                ? `Editar cliente: ${currentCliente.ClienteId || ""}`
                : "Crear nuevo cliente"}
            </h3>
            <button
              type="button"
              aria-label="Cerrar"
              className="text-gray-400 bg-transparent hover:bg-gray-200 hover:text-gray-900 rounded-lg text-sm w-8 h-8 ml-auto inline-flex justify-center items-center"
              onClick={onClose}
            >
              <svg
                className="w-3 h-3"
                aria-hidden="true"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 14 14"
              >
                <path
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="m1 1 6 6m0 0 6 6M7 7l6-6M7 7l-6 6"
                />
              </svg>
            </button>
          </div>
          <div className="p-6 space-y-6">
            <div className="grid grid-cols-6 gap-6">
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteRUC"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Cédula
                </label>
                <div className="flex gap-2 items-start">
                  <input
                    type="text"
                    name="ClienteRUC"
                    id="ClienteRUC"
                    inputMode="numeric"
                    placeholder="1234567"
                    value={formData.ClienteRUC}
                    onChange={(e) => {
                      // Solo dígitos; permite vaciar el campo.
                      const v = e.target.value.replace(/\D/g, "");
                      setFormData((prev) => ({
                        ...prev,
                        ClienteRUC: v,
                      }));
                    }}
                    className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block flex-1 p-2.5 tabular-nums"
                  />
                  <span className="text-gray-500 text-lg font-medium pt-2">
                    -
                  </span>
                  <input
                    type="text"
                    readOnly
                    aria-label="Dígito verificador (calculado)"
                    value={
                      formData.ClienteRUC && /^\d+$/.test(formData.ClienteRUC)
                        ? String(calcularDV(formData.ClienteRUC))
                        : ""
                    }
                    placeholder="DV"
                    className="bg-gray-100 border border-gray-300 text-gray-700 text-sm rounded-lg block w-14 p-2.5 text-center tabular-nums"
                  />
                </div>
                <p className="mt-1 text-xs text-gray-500">
                  El dígito verificador se calcula automáticamente
                </p>
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteNombre"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Nombre
                </label>
                <input
                  type="text"
                  name="ClienteNombre"
                  id="ClienteNombre"
                  value={formData.ClienteNombre}
                  onChange={handleInputChange}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 uppercase"
                  required
                />
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteApellido"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Apellido
                </label>
                <input
                  type="text"
                  name="ClienteApellido"
                  id="ClienteApellido"
                  value={formData.ClienteApellido}
                  onChange={handleInputChange}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 uppercase"
                />
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteDireccion"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Dirección
                </label>
                <input
                  type="text"
                  name="ClienteDireccion"
                  id="ClienteDireccion"
                  value={formData.ClienteDireccion}
                  onChange={handleInputChange}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5"
                />
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteTelefono"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Teléfono
                </label>
                <input
                  type="text"
                  name="ClienteTelefono"
                  id="ClienteTelefono"
                  value={formData.ClienteTelefono}
                  onChange={handleInputChange}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5"
                />
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteTipo"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Tipo
                </label>
                <select
                  name="ClienteTipo"
                  id="ClienteTipo"
                  value={formData.ClienteTipo}
                  onChange={handleInputChange}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5"
                  required
                >
                  <option value="MI">Minorista</option>
                  <option value="MA">Mayorista</option>
                </select>
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteSexo"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Sexo
                  {!esSocio && (
                    <span className="font-normal text-gray-500"> (opcional)</span>
                  )}
                </label>
                <select
                  name="ClienteSexo"
                  id="ClienteSexo"
                  value={formData.ClienteSexo || ""}
                  onChange={handleInputChange}
                  aria-invalid={errores.ClienteSexo ? true : undefined}
                  aria-describedby={
                    errores.ClienteSexo ? "ClienteSexo-error" : undefined
                  }
                  className={`bg-gray-50 border text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 ${
                    errores.ClienteSexo ? "border-red-500" : "border-gray-300"
                  }`}
                >
                  <option value="">Sin dato</option>
                  <option value="F">Femenino</option>
                  <option value="M">Masculino</option>
                </select>
                {errores.ClienteSexo && (
                  <p id="ClienteSexo-error" className="mt-1 text-xs text-red-600">
                    {errores.ClienteSexo}
                  </p>
                )}
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="ClienteFechaNacimiento"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Fecha de nacimiento
                  {!esSocio && (
                    <span className="font-normal text-gray-500"> (opcional)</span>
                  )}
                </label>
                <input
                  type="date"
                  name="ClienteFechaNacimiento"
                  id="ClienteFechaNacimiento"
                  value={(formData.ClienteFechaNacimiento as string) || ""}
                  onChange={handleInputChange}
                  aria-invalid={errores.ClienteFechaNacimiento ? true : undefined}
                  aria-describedby={
                    errores.ClienteFechaNacimiento
                      ? "ClienteFechaNacimiento-error"
                      : "ClienteFechaNacimiento-ayuda"
                  }
                  className={`bg-gray-50 border text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 ${
                    errores.ClienteFechaNacimiento
                      ? "border-red-500"
                      : "border-gray-300"
                  }`}
                />
                {errores.ClienteFechaNacimiento ? (
                  <p
                    id="ClienteFechaNacimiento-error"
                    className="mt-1 text-xs text-red-600"
                  >
                    {errores.ClienteFechaNacimiento}
                  </p>
                ) : (
                  <p
                    id="ClienteFechaNacimiento-ayuda"
                    className="mt-1 text-xs text-gray-500"
                  >
                    La de la persona, no la de hoy (edad entre {EDAD_MIN} y{" "}
                    {EDAD_MAX} años).
                  </p>
                )}
              </div>
              <div className="col-span-6 sm:col-span-3">
                <label
                  htmlFor="UsuarioId"
                  className="block mb-2 text-sm font-medium text-gray-900"
                >
                  Usuario ID
                </label>
                <input
                  type="text"
                  name="UsuarioId"
                  id="UsuarioId"
                  value={formData.UsuarioId ?? ""}
                  readOnly
                  disabled
                  className="bg-gray-100 border border-gray-300 text-gray-900 text-sm rounded-lg block w-full p-2.5"
                />
              </div>
            </div>
          </div>
          <div className="flex items-center p-6 space-x-2 border-t border-gray-200 rounded-b">
            <ActionButton
              label={currentCliente ? "Actualizar" : "Crear"}
              type="submit"
            />
            <ActionButton
              label="Cancelar"
              className="text-gray-500 bg-white hover:bg-gray-100 focus:ring-4 focus:outline-none focus:ring-blue-300 rounded-lg border border-gray-200 text-sm font-medium px-5 py-2.5 hover:text-gray-900 focus:z-10"
              onClick={onClose}
            />
          </div>
        </form>
      </div>
    </div>
  );
}
