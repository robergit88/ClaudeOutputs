# SAP HCM para ABAP: PA · PD · PY

> Modelo: **concepto → definición corta → ejemplos → dónde se ve (tabla/transacción) → "Para recordarlo"**.

```
            ┌──────────┐      ┌──────────┐      ┌──────────┐
            │   PD     │      │   PA     │      │   PY     │
            │ ¿Dónde?  │ ───► │ ¿Quién?  │ ───► │ ¿Cuánto? │
            │ HRP1nnn  │      │ PAnnnn   │      │ PCL2     │
            └──────────┘      └──────────┘      └──────────┘
```
**Para recordarlo:** PD dibuja la empresa, PA llena las sillas, PY paga a quien se sienta.

---

# 1. PA – Administración de personal

## Transacciones
- **PA20**: ver datos de un empleado.
- **PA30**: mantener infotipos.
- **PA40**: ejecutar medidas (alta, baja, traslado…).

## Infotipos clave
| Infotipo | Contenido |
|---|---|
| 0000 | Medidas |
| 0001 | Asignación organizativa |
| 0002 | Datos personales |
| 0003 | Status de nómina |
| 0006 | Direcciones |
| 0008 | Retribución básica |
| 0021 | Familiares |
| 0061 | Seguridad Social (ES) |
| 0062 | Datos fiscales / IRPF (ES) |
| 0092 | Antigüedad |
| 0105 | Comunicación (usuario SAP, email) |
| 9xxx | Infotipos de cliente |

## Infotipo
Bloque de datos de un empleado agrupados por tema, en el que **cada registro tiene validez** (BEGDA–ENDDA). Un cambio no sobrescribe: cierra el registro y abre otro, así que queda historia.

**Para recordarlo:** un infotipo es un tema con fechas, y cada cambio deja huella.

## Subtipo
División de un infotipo con **la misma estructura**, pero distinto tipo de registro.
- 0006: 1 = residencia permanente, 2 = residencia temporal.
- 0021: 1 = cónyuge, 2 = hijo.
- Tabla: **T591A**.

**Para recordarlo:** el infotipo es el cajón y los subtipos son las carpetas.

## Enlace temporal
Parametrización del infotipo (no es un dato del empleado): cuántos registros conviven y si se permiten huecos.

| Valor | Regla |
|---|---|
| 1 | Obligatorio, sin huecos, uno a la vez (0000, 0001, 0002) |
| 2 | Opcional, con huecos, sin solapes |
| 3 | Opcional, varios a la vez |
| A | Un solo registro 1800–9999, no se borra (0003) |
| B | Un solo registro, se puede borrar |
| T | Depende del subtipo |

- Infotipo: **T582A** (campo ZEITB). Subtipo: **T591A**.

**Para recordarlo:** 1 = obligatorio y continuo, 2 = opcional sin solapes, 3 = opcional con solapes.

## Propiedades del infotipo (V_T582A)
Carnet técnico del infotipo:
- Pantalla individual **2000**, lista **3000**.
- Módulo de diálogo **RP_nnnn** → module pool **MPnnnn00**.
- Estructura **Pnnnn**, tabla **PAnnnn**, tabla de candidatos **PBnnnn**.

**Para recordarlo:** la PA30 es el enchufe y el módulo de diálogo es la clavija.

## Infotipo a nivel de base de datos (SE11)
```
PAnnnn = MANDT
       + PAKEY    → clave:      ¿de quién y cuándo?  (PERNR, SUBTY, BEGDA, ENDDA, SEQNR…)
       + PSHD1    → auditoría:  ¿quién y cuándo lo tocó?  (UNAME, AEDTM, flags)
       + PSnnnn   → contenido:  ¿qué datos guarda?
            └─ CI_Pnnnn → campos Z
Pnnnn  = PSKEY (PAKEY + INFTY) + PSHD1 + PSnnnn   → la usan los programas
Qnnnn  = campos de pantalla (no se graban)
```
**Para recordarlo:** Clave + Auditoría + Contenido (+ Z).

## PM01
Crea infotipos 9xxx o amplía los standard (CI_Pnnnn) y genera tabla, estructuras y pantallas. La usa el **ABAP**.

## PA vs PB: empleados y candidatos
- **PA**: empleados, clave PERNR, PA20/30/40.
- **PB**: candidatos, clave APLNO, PB20/30/40.
- Comparten el contenido (PS0006 en PA0006 y PB0006). Al contratar, PB pasa a PA.

**Para recordarlo:** PB es la sala de espera y PA ya está dentro.

## PE03: características (features)
- Árbol de decisión "si… entonces…" sin código.
- Campos fijos de entrada (estructura como PME01) y un valor por rama.
- Tablas **T549D** (catálogo) y **T549B** (árbol).
- Ejemplos: ABKRS, NUMKR, LGMST.
- ABAP: **HR_FEATURE_BACKFIELD**.

**Para recordarlo:** PE03 es el BRFplus de HR.

## Report de PA
- BD lógica **PNPCE** (o PNP) → selección, pantalla y autorizaciones gratis. SE36 para verlas.
- Clase de informe HR → ajusta la pantalla de selección.
- `NODES PERAS` / `TABLES PERNR`.
- `INFOTYPES 0001, 0002…` → tablas P0001, P0002.
- `GET PERAS` → bucle por empleado.
- `RP_PROVIDE_FROM_LAST / FIRST`, `PROVIDE … ENDPROVIDE`, `REJECT`.

**Para recordarlo:** BDL + clase de informe + GET + INFOTYPES + macros.

## Funciones de PA
- **HR_READ_INFOTYPE** / **HR_READ_SUBTYPE**: leer.
- **HR_INFOTYPE_OPERATION**: escribir.
- **BAPI_EMPLOYEE_ENQUEUE / DEQUEUE**: bloquear antes de escribir.

**Para recordarlo:** leer libre, escribir con candado.

---

# 2. PD – Gestión organizacional (OM)

## Qué es
Modelo de la estructura de la empresa como **objetos unidos por relaciones**, todos con validez en el tiempo.

```
   O  Unidad organizativa
   │ 003 (pertenece a)
   S  Posición  ──007──►  C  Función (job)
   │ 008 (titular)
   P  Persona (empleado de PA)
```
**Para recordarlo:** O es el departamento, S la silla, C el tipo de silla y P quien se sienta.

## Objetos clave
| Tipo | Objeto |
|---|---|
| O | Unidad organizativa |
| S | Posición |
| C | Función |
| P | Persona |
| K | Centro de coste |

## Relaciones clave
| Relación | Significado |
|---|---|
| A/B 002 | Línea jerárquica (reporta a / es superior de) |
| A/B 003 | Pertenece a / incluye |
| A/B 007 | Describe (C ↔ S) |
| A/B 008 | Titular (S ↔ P) |
| A/B 012 | Dirige (S jefe ↔ O) |

- **A** = de abajo arriba, **B** = de arriba abajo.

**Para recordarlo:** A sube, B baja.

## Transacciones
- **PPOME** / **PPOCE**: mantener / crear la estructura de forma gráfica.
- **PP01**: mantener infotipos de cualquier objeto (genérica).
- **PO10** (O), **PO13** (S), **PO03** (C): mantener por tipo de objeto.

## Infotipos de PD
| Infotipo | Contenido |
|---|---|
| 1000 | Objeto (existe, nombre corto y largo) |
| 1001 | Relaciones |
| 1002 | Descripción |

## Conceptos clave
- **Variante de plan (PLVAR)**: versión del organigrama. La activa está en T77S0 (PLOGI PLOGI), normalmente 01.
- **Status (ISTAT)**: 1 = activo, 2 = planificado…
- **Vía de evaluación**: camino para recorrer relaciones (ej. O-S-P). Tabla **T77AW**.
- **Integración PA-PD**: el IT0001 de PA (PLANS, ORGEH) se alimenta de PD. Switch en T77S0 (PLOGI ORGA).

**Para recordarlo:** la variante es la versión, la vía de evaluación es el GPS.

## Infotipo a nivel de base de datos (SE11)
```
HRPnnnn = MANDT
        + HRIKEY    → clave:     PLVAR, OTYPE, OBJID, ISTAT, BEGDA, ENDDA…
        + HRIADMIN  → auditoría: UNAME, AEDTM
        + HRInnnn   → contenido
HRP1001 añade: RSIGN (A/B), RELAT (003…), SCLAS (tipo destino), SOBID (id destino)
```
**Para recordarlo:** misma receta que PA, distintos nombres.

## Report de PD
- BD lógica **PCH**, `TABLES OBJEC`, `GET OBJEC`.
- Recorrido por vía de evaluación desde la pantalla de selección.

## Funciones de PD
- **RH_STRUC_GET**: recorrer la estructura con una vía de evaluación (ej. empleados de una unidad).
- **RH_READ_INFTY**: leer infotipos de objetos de PD.

**Para recordarlo:** STRUC recorre, READ_INFTY lee.

---

# 3. PY – Nómina (España)

## Qué es
Cálculo periódico que convierte los datos de PA (y Tiempos) en **resultados de nómina**, guardados en **clusters**, no en tablas transparentes.

```
 PA (0008, 0014, 0015…) ──►  Esquema + PCR  ──►  Resultados  ──►  PCL2 (cluster)
                              (PC00_M04_CALC)      RT, CRT, WPBP…
```
**Para recordarlo:** entran infotipos, salen conceptos, se guardan en cluster.

## Transacciones
- **PA03**: registro de control del área de nómina (liberar, corrección, fin).
- **PC00_M04_CALC**: cálculo de nómina España.
- **PC00_M04_CEDT**: recibo de nómina.
- **PC00_M99_CIPE**: contabilización a FI/CO.
- **PE01** (esquemas), **PE02** (reglas PCR), **PE04** (funciones y operaciones).

## Conceptos clave
- **Área de nómina (ABKRS)**: grupo de empleados que se pagan juntos y con el mismo periodo. Propuesta por la feature ABKRS.
- **Registro de control**: semáforo del área. Liberado = se calcula y PA queda bloqueado para el periodo.
- **Concepto de nómina (wage type)**: cada línea de la nómina. Tabla **T512W**, textos **T512T**.
  - Conceptos de cliente: empiezan por número o letra.
  - Técnicos: empiezan por **/** (ej. /101 bruto, /560 importe a pagar).
- **Esquema**: el guion del cálculo. **PCR**: reglas dentro del guion.
- **Retroactividad**: si cambia un dato pasado, se recalculan periodos anteriores.

**Para recordarlo:** el esquema es el guion, la PCR la escena y el concepto el resultado.

## Resultados a nivel de base de datos
- Cluster **PCL2** (resultados), PCL1 (datos de tiempos y otros).
- **RGDIR**: directorio de resultados (qué periodos existen para el empleado).
- Tablas de resultados más usadas:

| Tabla | Contenido |
|---|---|
| RT | Conceptos del periodo |
| CRT | Acumulados |
| WPBP | Datos laborales del periodo |
| BT | Transferencias bancarias |

- Estructura en ABAP: **PAY99_RESULT** (internacional) o la del país (PAYES_RESULT, verificar en el sistema).

**Para recordarlo:** RGDIR es el índice, RT el contenido.

## Report de PY
1. BD lógica PNPCE para seleccionar empleados.
2. **CU_READ_RGDIR**: obtener los periodos.
3. **PYXX_READ_PAYROLL_RESULT**: leer el resultado de cada periodo.
4. Recorrer **RT** y filtrar los conceptos que interesen.

**Para recordarlo:** índice → resultado → RT.

## Ampliaciones en PY
- PCR Z (PE02), funciones y operaciones Z (PE04), esquema Z copiado del standard.
- Regla: nunca modificar el esquema standard, siempre copiar a Z.

---

# Resumen final
| | PA | PD | PY |
|---|---|---|---|
| Responde | ¿Quién? | ¿Dónde? | ¿Cuánto? |
| Datos en | PAnnnn | HRPnnnn | PCL2 (cluster) |
| BD lógica | PNPCE | PCH | PNPCE |
| Función estrella | HR_READ_INFOTYPE | RH_STRUC_GET | PYXX_READ_PAYROLL_RESULT |
