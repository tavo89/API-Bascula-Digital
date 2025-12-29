# API Báscula Digital USB

API REST para leer datos de básculas digitales conectadas por puerto USB/Serial.

Compatible con la mayoría de básculas que usan protocolo serial. Incluye auto-detección de formatos de datos y múltiples métodos de conexión.

## 📋 Requisitos Previos

- **Node.js** v14 o superior ([Descargar](https://nodejs.org/))
- **Báscula digital** con puerto USB o Serial
- **Windows** (ajustar rutas de puerto para Linux/Mac)

## 🚀 Instalación

### Paso 1: Instalar Node.js
1. Descargue Node.js desde https://nodejs.org/
2. Instale con las opciones predeterminadas
3. Verifique la instalación:
```bash
node --version
npm --version
```

### Paso 2: Instalar Dependencias
Abra PowerShell o CMD en la carpeta del proyecto y ejecute:
```bash
npm install
```

### Paso 3: Configurar Puerto COM

1. **Identificar el puerto de su báscula:**
   - Conecte la báscula al USB
   - Abra "Administrador de Dispositivos" (Windows)
   - Busque en "Puertos (COM y LPT)"
   - Anote el número de puerto (ej: COM3, COM4, COM5)

2. **Editar configuración en `server.js`:**
```javascript
const CONFIG_BASCULA = {
  puerto: 'COM4',              // Puerto USB (COM3, COM4, COM5, etc.)
  baudRate: 9600,              // Velocidad de comunicación (9600, 4800, 19200, 38400)
  autoDetectarBaudRate: false, // true = prueba automáticamente diferentes velocidades
  dataBits: 8,
  parity: 'none',
  stopBits: 1
};
```

### Paso 4: Iniciar la API

**Opción 1 - Usar el archivo batch (recomendado):**
```bash
iniciar_bascula.bat
```

**Opción 2 - Comando manual:**
```bash
npm start
```

La API estará disponible en: `http://localhost:3001`

## 📡 Endpoints de la API

### 📊 Lectura de Peso

#### 1. Obtener Peso Actual
```http
GET http://localhost:3001/api/bascula/peso
```

**Respuesta exitosa:**
```json
{
  "success": true,
  "peso": 12.50,
  "unidad": "kg",
  "estable": true,
  "timestamp": "2025-12-29T10:30:00.000Z"
}
```

**Respuesta sin conexión:**
```json
{
  "success": false,
  "error": "Báscula no conectada",
  "peso": 0
}
```

### 🔌 Estado y Diagnóstico

#### 2. Verificar Estado de Conexión
```http
GET http://localhost:3001/api/bascula/status
```

**Respuesta:**
```json
{
  "conectado": true,
  "puerto": "COM4",
  "baudRate": 9600,
  "ultimaLectura": "2025-12-29T10:30:00.000Z",
  "ultimoError": "",
  "intentandoReconectar": false,
  "reconexionAutomatica": true,
  "configuracion": {
    "path": "COM4",
    "baudRate": 9600,
    "dataBits": 8,
    "parity": "none",
    "stopBits": 1
  }
}
```

#### 3. Datos de Debug (Diagnóstico)
```http
GET http://localhost:3001/api/bascula/debug
```

Muestra datos RAW recibidos de la báscula para diagnóstico.

#### 4. Listar Puertos COM Disponibles
```http
GET http://localhost:3001/api/bascula/puertos
```

**Respuesta:**
```json
{
  "success": true,
  "puertos": [
    {
      "path": "COM3",
      "manufacturer": "USB Serial Port",
      "serialNumber": "12345",
      "pnpId": "USB\\VID_067B&PID_2303"
    }
  ]
}
```

### ⚙️ Comandos y Configuración

#### 5. Enviar Comando de Tara (Cero)
```http
POST http://localhost:3001/api/bascula/tara
```

#### 6. Solicitar Peso Manualmente
```http
POST http://localhost:3001/api/bascula/solicitar-peso
Content-Type: application/json

{
  "comando": "W\r\n"  // Opcional: comando personalizado
}
```

#### 7. Cambiar Configuración del Puerto
```http
POST http://localhost:3001/api/bascula/configurar
Content-Type: application/json

{
  "path": "COM5",
  "baudRate": 9600,
  "dataBits": 8,
  "parity": "none",
  "stopBits": 1
}
```

#### 8. Probar BaudRates Automáticamente
```http
POST http://localhost:3001/api/bascula/probar-baudrates
```

#### 9. Cambiar Modo Parser
```http
POST http://localhost:3001/api/bascula/cambiar-parser
Content-Type: application/json

{
  "modo": "readline"  // Opciones: "readline", "timeout", "raw"
}
```

#### 10. Reconexión Automática
```http
POST http://localhost:3001/api/bascula/reconexion-automatica
Content-Type: application/json

{
  "activar": true  // true o false
}
```

#### 11. Reconectar Báscula Manualmente
```http
POST http://localhost:3001/api/bascula/reconectar
```

#### 12. Limpiar Buffer de Debug
```http
POST http://localhost:3001/api/bascula/limpiar-buffer
```

## 🔧 Integración con PHP

### Ejemplo de uso en su sistema PHP:

```php
<?php
/**
 * Función para obtener peso de la báscula
 */
function obtenerPesoBascula() {
    $url = 'http://localhost:3001/api/bascula/peso';
    
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 5);
    
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    
    if ($httpCode == 200) {
        $data = json_decode($response, true);
        if ($data['success']) {
            return $data['peso'];
        }
    }
    
    return 0;
}

// Uso en su sistema de facturación
$peso = obtenerPesoBascula();
echo "Peso actual: " . $peso . " kg";
?>
```

### JavaScript (AJAX):

```javascript
// Obtener peso de la báscula
function leerPesoBascula() {
    $.ajax({
        url: 'http://localhost:3001/api/bascula/peso',
        type: 'GET',
        dataType: 'json',
        success: function(response) {
            if (response.success) {
                $('#peso').val(response.peso);
                console.log('Peso: ' + response.peso + ' ' + response.unidad);
            }
        },
        error: function(xhr, status, error) {
            console.error('Error al leer báscula:', error);
        }
    });
}

// Llamar cada 2 segundos para actualización en tiempo real
setInterval(leerPesoBascula, 2000);
```

## 🔍 Solución de Problemas

### Error: "Puerto no encontrado" o "Access Denied"
- Verifique que el puerto COM es correcto en el Administrador de Dispositivos
- Cierre otros programas que puedan estar usando el puerto (Arduino IDE, PuTTY, etc.)
- Ejecute PowerShell/CMD como Administrador
- Intente desconectar y reconectar la báscula

### Error: "SetCommState error code 31"
Ver archivo [SOLUCION_ERROR_31.txt](SOLUCION_ERROR_31.txt) para solución detallada.

**Causas comunes:**
1. Otro programa usa el puerto
2. BaudRate incorrecto
3. Permisos insuficientes
4. Puerto desconectado

### La API no lee el peso
1. **Verificar conexión física:** Revise que la báscula esté encendida y conectada
2. **Revisar logs:** La consola muestra datos RAW recibidos
3. **Probar comandos:** Use `/api/bascula/solicitar-peso` para activar la báscula
4. **Cambiar baudRate:** Use `/api/bascula/probar-baudrates` para auto-detección
5. **Cambiar modo parser:** Use `/api/bascula/cambiar-parser` para probar otros modos
6. **Ver datos RAW:** Use `/api/bascula/debug` para ver qué datos se están recibiendo

### La báscula envía datos pero no se interpretan
El sistema incluye detección automática de 8 formatos diferentes:
- Número simple: `12.50 kg`
- Con prefijo: `ST,GS,  12.50kg`
- Con signo: `+012.50`
- Protocolo Toledo: `N     12.50 kg`
- Decimal genérico: `+12.50`
- Números enteros: `125` (convertido automáticamente)
- Gramos: `1250g` (convertido a kg)
- BCD (Binary Coded Decimal)

Si aún así no funciona, revise los logs detallados en consola o use `/api/bascula/debug`.

## 🎯 Características Avanzadas

### Auto-detección de BaudRate
Active en `server.js`:
```javascript
const CONFIG_BASCULA = {
  autoDetectarBaudRate: true  // Prueba automáticamente 9600, 4800, 19200, etc.
}
```

### Reconexión Automática
La API reconecta automáticamente si se pierde la conexión. Desactive con:
```http
POST /api/bascula/reconexion-automatica
{"activar": false}
```

### Múltiples Modos de Parser
- **readline**: Lee hasta encontrar `\r\n` (más común)
- **timeout**: Lee cuando hay pausa de 50ms entre datos
- **raw**: Procesa cada byte individualmente

Cambie el modo según el comportamiento de su báscula.

### Monitor en Tiempo Real
Abra `monitor.html` en su navegador para ver lecturas en tiempo real con interfaz gráfica.

## 📝 Archivos del Proyecto

```
API_Bascula/
├── server.js                      # Servidor principal de la API
├── package.json                   # Dependencias del proyecto
├── iniciar_bascula.bat           # Script para iniciar la API fácilmente
├── monitor.html                   # Monitor visual en tiempo real
├── README.md                      # Este archivo
├── INSTRUCCIONES_INSTALACION.txt # Guía de instalación paso a paso
└── SOLUCION_ERROR_31.txt         # Solución de errores comunes
```

## 🛠️ Dependencias

- **express**: Framework web para la API REST
- **cors**: Permite peticiones desde otros dominios
- **serialport**: Comunicación con puerto serial/USB
- **@serialport/parser-readline**: Parser para datos con delimitador
- **@serialport/parser-byte-length**: Parser por longitud de bytes
- **@serialport/parser-inter-byte-timeout**: Parser con timeout entre bytes

## 📜 Licencia

Este proyecto es de código abierto para uso educativo y comercial.

## 🤝 Soporte

Para problemas o consultas:
1. Revise los logs en la consola (muy detallados)
2. Use `/api/bascula/debug` para diagnóstico
3. Consulte `SOLUCION_ERROR_31.txt` para errores comunes
4. Verifique la configuración en `server.js`

---

**Versión:** 1.0.0  
**Puerto:** 3001  
**Compatible con:** Windows, Linux, macOS  
**Node.js requerido:** v14+
- Cierre cualquier otro programa que esté usando el puerto (ej: Hyperterminal)
- Ejecute como Administrador

### La báscula no envía datos
1. Verifique el `baudRate` en el manual de su báscula (común: 9600, 4800, 19200)
2. Ajuste el formato de lectura en la función `procesarDatos()`
3. Use un terminal serial para verificar el formato de salida

### Formato de datos incorrecto
Cada fabricante tiene su propio formato. Ejemplos comunes:

- **Formato 1:** `   12.50 kg`
- **Formato 2:** `ST,GS,  12.50kg`
- **Formato 3:** `+012.50\r\n`

Ajuste la función `procesarDatos()` según el formato de su báscula.

## 📝 Configuraciones Comunes de Básculas

| Marca | BaudRate | Formato |
|-------|----------|---------|
| Torrey | 9600 | `   XX.XX kg` |
| Rhino | 9600 | `+XXXXX\r\n` |
| Excell | 4800 | `ST,GS,XX.XXkg` |
| Generic | 9600 | Varía |

## 🚀 Ejecutar como Servicio (Opcional)

Para que la API se ejecute automáticamente al iniciar Windows, use **PM2**:

```bash
npm install -g pm2
pm2 start server.js --name api-bascula
pm2 startup
pm2 save
```

## 📞 Soporte

Para configuraciones específicas de su báscula, consulte el manual del fabricante o proporcione el modelo para asistencia específica.
