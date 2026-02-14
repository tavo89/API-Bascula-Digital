/**
 * API REST para lectura de Báscula Digital USB
 * Compatible con la mayoría de básculas que usan protocolo serial
 */

const express = require('express');
const cors = require('cors');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const { ByteLengthParser } = require('@serialport/parser-byte-length');
const { InterByteTimeoutParser } = require('@serialport/parser-inter-byte-timeout');

const app = express();
const PORT = 3001;

// Middleware
app.use(cors());
app.use(express.json());

// Variable global para almacenar la última lectura
let ultimaLectura = {
  peso: 0,
  unidad: 'kg',
  estable: false,
  timestamp: null
};

// ============================================================================
// CONFIGURACIÓN DE LA BÁSCULA - AJUSTAR SEGÚN SU MODELO
// ============================================================================
const CONFIG_BASCULA = {
  puerto: 'COM4',           // Puerto USB (COM3, COM4, COM5, etc.)
  baudRate: 9600,           // Velocidad de comunicación
                            // Valores comunes: 9600, 4800, 19200, 38400, 2400
  autoDetectarBaudRate: false, // true = prueba automáticamente diferentes velocidades
                               // false = usa solo el baudRate configurado arriba
  dataBits: 8,
  parity: 'none',
  stopBits: 1
};
// ============================================================================

// Buffer para datos crudos (diagnóstico)
let datosRawBuffer = [];
const MAX_BUFFER_SIZE = 50;

// Buffer de acumulación temporal para datos fragmentados
let bufferTemporal = '';
let timerBuffer = null;
const TIEMPO_ESPERA_BUFFER = 100; // ms para acumular datos

// Configuración del puerto serial
let PUERTO_CONFIG = {
  path: CONFIG_BASCULA.puerto,
  baudRate: CONFIG_BASCULA.baudRate,
  dataBits: CONFIG_BASCULA.dataBits,
  parity: CONFIG_BASCULA.parity,
  stopBits: CONFIG_BASCULA.stopBits,
  autoOpen: false
};

// BaudRates comunes para auto-detección
const BAUD_RATES_COMUNES = [9600, 4800, 19200, 38400, 2400, 1200, 115200];
let intentoBaudRate = BAUD_RATES_COMUNES.indexOf(CONFIG_BASCULA.baudRate);
if (intentoBaudRate === -1) intentoBaudRate = 0;
let tiempoUltimoPesoValido = Date.now();
let intentosSinDatos = 0;
const MAX_INTENTOS_SIN_DATOS = 3;
const TIEMPO_ESPERA_DATOS = 10000;

let port = null;
let parser = null;
let conectado = false;
let intentandoReconectar = false;
let ultimoError = '';
let modoParser = 'readline'; // 'readline', 'timeout', 'raw'
let datosRawSinProcesar = []; // Datos completamente crudos
let reconexionAutomatica = true; // Controlar si se debe reconectar automáticamente
let cierreIntencional = false; // Flag para cierres intencionales

/**
 * Registrar errores relevantes para diagnóstico
 */
function registrarError(origen, error) {
  const detalle = error && error.message ? error.message : error || 'Error desconocido';
  const marcaTiempo = new Date().toISOString();
  ultimoError = `[${marcaTiempo}] ${origen}: ${detalle}`;
  console.error(`❌ [${origen}]`, detalle);
}

/**
 * Enviar comandos al puerto serial con manejo de errores y bitácora
 */
function enviarComandoSeguro(comando, descripcion = 'Comando') {
  return new Promise((resolve, reject) => {
    if (!port || !port.isOpen) {
      const error = new Error('Puerto serial no está abierto');
      registrarError(descripcion, error);
      return reject(error);
    }

    console.log(`📤 [${descripcion}] -> ${JSON.stringify(comando)}`);
    port.write(comando, (err) => {
      if (err) {
        registrarError(descripcion, err);
        return reject(err);
      }
      console.log(`✓ [${descripcion}] enviado correctamente`);
      resolve();
    });
  });
}

/**
 * Secuencia estándar de activación de báscula
 */
function enviarComandosActivacion() {
  const comandosIniciales = [
    { delay: 0, comando: 'W\r\n', descripcion: 'Activación W (Weight)' },
    { delay: 500, comando: 'P\r\n', descripcion: 'Activación P (Print)' },
    { delay: 1000, comando: 'S\r\n', descripcion: 'Activación S (Send)' },
    { delay: 1500, comando: '\r\n', descripcion: 'Activación Enter' }
  ];

  comandosIniciales.forEach(({ delay, comando, descripcion }) => {
    setTimeout(() => {
      enviarComandoSeguro(comando, descripcion).catch(() => {
        // Error ya registrado por enviarComandoSeguro
      });
    }, delay);
  });
}

/**
 * Cerrar puerto de forma segura
 */
function cerrarPuertoSeguro() {
  return new Promise((resolve) => {
    if (!port) {
      resolve();
      return;
    }
    
    try {
      if (port.isOpen) {
        console.log('🔌 Cerrando puerto serial...');
        port.close((err) => {
          if (err) {
            registrarError('Cerrar puerto', err);
          } else {
            console.log('✓ Puerto cerrado correctamente');
          }
          port = null;
          resolve();
        });
      } else {
        port = null;
        resolve();
      }
    } catch (e) {
      registrarError('Cerrar puerto (excepción)', e);
      port = null;
      resolve();
    }
  });
}

/**
 * Inicializar conexión con la báscula
 */
async function inicializarBascula() {
  if (intentandoReconectar) {
    console.log('⏳ Ya hay un intento de conexión en curso...');
    return;
  }
  
  intentandoReconectar = true;
  
  try {
    // Cerrar puerto anterior de forma segura
    await cerrarPuertoSeguro();
    
    // Esperar un momento para que el sistema operativo libere el puerto
    await new Promise(resolve => setTimeout(resolve, 500));
    
    console.log(`🔌 Intentando conectar: ${PUERTO_CONFIG.path} @ ${PUERTO_CONFIG.baudRate} baud (Modo: ${modoParser})`);
    
    port = new SerialPort(PUERTO_CONFIG);
    
    port.on('open', () => {
      console.log(`✓ Conexión establecida en puerto ${PUERTO_CONFIG.path} @ ${PUERTO_CONFIG.baudRate} baud`);
      console.log(`📡 Modo parser: ${modoParser}`);
      conectado = true;
      intentandoReconectar = false;
      ultimoError = '';
      
      // Auto-detección de baudRate (solo si está habilitada)
      if (CONFIG_BASCULA.autoDetectarBaudRate) {
        setTimeout(() => {
          const tiempoSinDatos = Date.now() - tiempoUltimoPesoValido;
          if (tiempoSinDatos > TIEMPO_ESPERA_DATOS && conectado) {
            console.warn(`⚠️  No se recibieron datos válidos en ${TIEMPO_ESPERA_DATOS/1000} segundos`);
            intentosSinDatos++;
            
            if (intentosSinDatos >= MAX_INTENTOS_SIN_DATOS) {
              console.warn(`🔄 Probando siguiente baudRate...`);
              intentosSinDatos = 0;
              cierreIntencional = true;
              if (port && port.isOpen) port.close();
              setTimeout(() => {
                intentoBaudRate = (intentoBaudRate + 1) % BAUD_RATES_COMUNES.length;
                PUERTO_CONFIG.baudRate = BAUD_RATES_COMUNES[intentoBaudRate];
                inicializarBascula();
              }, 1000);
            }
          }
        }, TIEMPO_ESPERA_DATOS);
      }
      
      // Enviar comando para solicitar peso (algunas básculas lo necesitan)
      setTimeout(() => {
        console.log('📤 Enviando comandos de activación a la báscula...');
        enviarComandosActivacion();
      }, 1000);
    });

    // ============= CAPTURA RAW (Sin parser - TODO) =============
    port.on('data', (rawData) => {
      const dataStr = rawData.toString('utf8');
      const dataHex = rawData.toString('hex');
      const dataBytes = Array.from(rawData);
      
      // Solo mostrar detalles si tiene más de 3 caracteres o contiene dígitos
      const tieneDigitos = /\d/.test(dataStr);
      const esRelevante = rawData.length > 3 || tieneDigitos;
      
      if (esRelevante) {
        console.log('\n╔═══════════════════════════════════════════════════════════╗');
        console.log('║  📡 DATOS RECIBIDOS                                       ║');
        console.log('╚═══════════════════════════════════════════════════════════╝');
        console.log('📝 String UTF-8:', JSON.stringify(dataStr));
        console.log('📝 String ASCII:', dataStr.replace(/[^\x20-\x7E]/g, '·'));
        console.log('🔢 Bytes decimales:', dataBytes.join(' '));
        console.log('🔤 Bytes hexadecimal:', dataHex.match(/.{1,2}/g).join(' '));
        console.log('📏 Longitud:', rawData.length, 'bytes');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
      } else {
        // Solo log simple para caracteres de control
        console.log(`📨 Carácter control recibido: "${dataStr}" (hex: ${dataHex})`);
      }
      
      // Guardar datos completamente crudos
      datosRawSinProcesar.push({
        raw: dataStr,
        hex: dataHex,
        bytes: dataBytes,
        length: rawData.length,
        timestamp: new Date().toISOString()
      });
      
      if (datosRawSinProcesar.length > 30) {
        datosRawSinProcesar.shift();
      }
      
      // Acumular datos en buffer temporal (solo si contiene dígitos)
      if (/\d/.test(dataStr)) {
        bufferTemporal += dataStr;
      } else {
        // Si son solo caracteres de control, no acumular
        bufferTemporal = '';
      }
      
      // Limpiar buffer si excede tamaño razonable (evitar acumulación infinita)
      if (bufferTemporal.length > 50) {
        bufferTemporal = '';
      }
      
      // Cancelar timer anterior si existe
      if (timerBuffer) {
        clearTimeout(timerBuffer);
      }
      
      // Procesar el buffer después de un breve período sin nuevos datos
      timerBuffer = setTimeout(() => {
        if (bufferTemporal.trim().length > 0) {
          console.log('🔄 Procesando buffer acumulado:', JSON.stringify(bufferTemporal));
          const peso = procesarDatos(Buffer.from(bufferTemporal));
          if (peso !== null && peso > 0) {
            console.log('✅ ¡PESO DETECTADO!:', peso, 'kg');
            tiempoUltimoPesoValido = Date.now();
            intentosSinDatos = 0;
            ultimaLectura = {
              peso: peso,
              unidad: 'kg',
              estable: true,
              timestamp: new Date().toISOString()
            };
          }
        }
        bufferTemporal = ''; // Limpiar buffer
      }, TIEMPO_ESPERA_BUFFER);
      
      // También procesar datos inmediatos (para respuesta rápida si el dato es completo)
      const pesoInmediato = procesarDatos(rawData);
      if (pesoInmediato !== null && pesoInmediato > 0) {
        console.log('✅ ¡PESO DETECTADO (inmediato)!:', pesoInmediato, 'kg');
        tiempoUltimoPesoValido = Date.now();
        intentosSinDatos = 0;
        ultimaLectura = {
          peso: pesoInmediato,
          unidad: 'kg',
          estable: true,
          timestamp: new Date().toISOString()
        };
        // Limpiar buffer ya que obtuvimos un peso válido
        bufferTemporal = '';
        if (timerBuffer) {
          clearTimeout(timerBuffer);
        }
      }
      // No mostrar advertencia para caracteres simples de control
    });
    
    // ============= PARSER CON DELIMITADOR (Alternativo) =============
    if (modoParser === 'readline') {
      parser = port.pipe(new ReadlineParser({ delimiter: '\r\n' }));
      parser.on('data', (data) => {
        const dataStr = data.toString();
        console.log('📦 [Parser ReadLine]:', dataStr);
        guardarEnBuffer(dataStr);
      });
      parser.on('error', (error) => registrarError('Parser ReadLine', error));
    } else if (modoParser === 'timeout') {
      // Lee datos cuando hay pausa de 50ms entre bytes
      parser = port.pipe(new InterByteTimeoutParser({ interval: 50 }));
      parser.on('data', (data) => {
        const dataStr = data.toString();
        console.log('📦 [Parser Timeout]:', dataStr);
        guardarEnBuffer(dataStr);
      });
      parser.on('error', (error) => registrarError('Parser Timeout', error));
    }

    port.on('error', (err) => {
      registrarError('Puerto serial', err);
      const errorMsg = err && err.message ? err.message : String(err);
      
      // Error 31 = Puerto ocupado o configuración incorrecta
      if (errorMsg.includes('error code 31') || errorMsg.includes('Access denied')) {
        console.error('\n⚠️  ERROR COMÚN - Posibles causas:');
        console.error('   1. Otro programa está usando el puerto (Hyperterminal, Arduino IDE, etc.)');
        console.error('   2. El puerto no existe o está desconectado');
        console.error('   3. No tiene permisos (ejecutar como Administrador)');
        console.error('   4. baudRate incorrecto\n');
      }
      
      conectado = false;
      intentandoReconectar = false;
    });

    port.on('close', (err) => {
      if (err) {
        registrarError('Cierre de puerto', err);
      }
      console.log('🔌 Conexión cerrada');
      conectado = false;
      intentandoReconectar = false;
      
      // Solo reconectar si NO es un cierre intencional y la reconexión automática está activa
      if (cierreIntencional) {
        console.log('ℹ️  Cierre intencional, no se reconectará automáticamente');
        cierreIntencional = false;
        return;
      }
      
      if (!reconexionAutomatica) {
        console.log('ℹ️  Reconexión automática desactivada');
        return;
      }
      
      // Reconectar con la misma configuración
      if (ultimoError) {
        console.log('⏳ Reintentando conexión en 5 segundos...');
        setTimeout(inicializarBascula, 5000);
      } else {
        console.log('✓ Conexión cerrada normalmente. Use el endpoint /reconectar si necesita reconectar.');
      }
    });
    
    // Abrir el puerto
    port.open((err) => {
      if (err) {
        registrarError('Apertura de puerto', err);
        conectado = false;
        intentandoReconectar = false;
        
        // Reintentar con la misma configuración
        console.log('⏳ Reintentando en 5 segundos...');
        setTimeout(inicializarBascula, 5000);
      }
    });

  } catch (error) {
    registrarError('Inicializar báscula', error);
    conectado = false;
    intentandoReconectar = false;
    
    // Reintentar conexión con la misma configuración
    console.log('⏳ Reintentando en 5 segundos...');
    setTimeout(inicializarBascula, 5000);
  }
}

/**
 * Guardar en buffer de diagnóstico
 */
function guardarEnBuffer(dataStr) {
  datosRawBuffer.push({
    data: dataStr,
    hex: Buffer.from(dataStr).toString('hex'),
    timestamp: new Date().toISOString()
  });
  
  if (datosRawBuffer.length > MAX_BUFFER_SIZE) {
    datosRawBuffer.shift();
  }
}

/**
 * Procesar datos de la báscula
 * Intenta múltiples formatos comunes automáticamente
 */
function procesarDatos(data) {
  try {
    const dataStr = data.toString('utf8').trim();
    
    // Ignorar strings vacíos
    if (dataStr.length === 0) {
      return null;
    }
    
    // Ignorar caracteres de control simples (1-2 caracteres sin dígitos)
    if (dataStr.length <= 2 && !/\d/.test(dataStr)) {
      return null;
    }
    
    // Ignorar datos de un solo dígito (ruido o datos incompletos)
    if (/^\s*\d\s*$/.test(dataStr)) {
      console.log('⚠️  Dato de un solo dígito ignorado:', JSON.stringify(dataStr));
      return null;
    }
    
    // Ignorar datos que son solo caracteres no imprimibles o de control
    if (/^[^\x20-\x7E]+$/.test(dataStr) || dataStr.length < 2) {
      return null;
    }
    
    // Ignorar si contiene más de 50% de caracteres no válidos
    const caracteresValidos = (dataStr.match(/[\x20-\x7E]/g) || []).length;
    if (caracteresValidos < dataStr.length * 0.5) {
      return null;
    }
    
    console.log('🔍 Procesando:', JSON.stringify(dataStr));
    
    // ========== FORMATO 1: Número simple con espacios "   12.50 kg" ==========
    let match = dataStr.match(/\s*([+-]?\d+\.?\d*)\s*(kg|g|lb)?/i);
    if (match && match[1]) {
      const peso = parseFloat(match[1]);
      // Solo aceptar si tiene decimal O tiene al menos 2 dígitos
      if (!isNaN(peso) && (match[1].includes('.') || match[1].length >= 2)) {
        console.log('✓ Formato 1 detectado (número simple):', peso);
        return peso;
      }
    }
    
    // ========== FORMATO 2: Con prefijo ST,GS "ST,GS,  12.50kg" ==========
    match = dataStr.match(/ST,\s*GS,\s*([+-]?\d+\.?\d*)/i);
    if (match && match[1]) {
      const peso = parseFloat(match[1]);
      if (!isNaN(peso)) {
        console.log('✓ Formato 2 detectado (ST,GS):', peso);
        return peso;
      }
    }
    
    // ========== FORMATO 3: Con signo adelante "+012.50" ==========
    match = dataStr.match(/([+-])(\d{5,})/);
    if (match) {
      const numStr = match[2];
      // Insertar punto decimal (ej: 01250 -> 12.50)
      const peso = parseFloat(numStr.slice(0, -2) + '.' + numStr.slice(-2));
      if (!isNaN(peso)) {
        console.log('✓ Formato 3 detectado (signo+número):', peso);
        return match[1] === '-' ? -peso : peso;
      }
    }
    
    // ========== FORMATO 4: Protocolo Toledo "N     12.50 kg" ==========
    match = dataStr.match(/[NS]\s+([+-]?\d+\.?\d*)\s*(kg|g|lb)?/i);
    if (match && match[1]) {
      const peso = parseFloat(match[1]);
      if (!isNaN(peso)) {
        console.log('✓ Formato 4 detectado (Toledo):', peso);
        return peso;
      }
    }
    
    // ========== FORMATO 5: Cualquier número decimal ==========
    match = dataStr.match(/([+-]?\d+\.\d+)/);
    if (match && match[1]) {
      const peso = parseFloat(match[1]);
      if (!isNaN(peso)) {
        console.log('✓ Formato 5 detectado (decimal genérico):', peso);
        return peso;
      }
    }
    
    // ========== FORMATO 6: Número entero sin decimal ==========
    match = dataStr.match(/([+-]?\d+)(?!\d)/);
    if (match && match[1]) {
      const peso = parseFloat(match[1]);
      // Solo aceptar enteros de 2 o más dígitos
      if (!isNaN(peso) && peso > 0 && match[1].length >= 2) {
        console.log('✓ Formato 6 detectado (entero):', peso);
        return peso;
      }
    }
    
    // ========== FORMATO 7: Peso en gramos (convertir a kg) ==========
    match = dataStr.match(/(\d+)\s*g\s*$/i);
    if (match && match[1]) {
      const gramos = parseFloat(match[1]);
      const peso = gramos / 1000;
      console.log('✓ Formato 7 detectado (gramos a kg):', peso);
      return peso;
    }
    
    // ========== FORMATO 8: Bytes en formato específico (ej: 0x00 0x12 0x50) ==========
    // Algunas básculas envían peso en bytes específicos
    const bytes = Array.from(data);
    if (bytes.length >= 6) {
      // Intentar interpretar como BCD (Binary Coded Decimal)
      try {
        let pesoStr = '';
        for (let i = 0; i < bytes.length; i++) {
          if (bytes[i] >= 0x30 && bytes[i] <= 0x39) { // Caracteres '0'-'9'
            pesoStr += String.fromCharCode(bytes[i]);
          } else if (bytes[i] === 0x2E) { // Punto decimal '.'
            pesoStr += '.';
          }
        }
        if (pesoStr.length > 0) {
          const peso = parseFloat(pesoStr);
          if (!isNaN(peso) && peso > 0) {
            console.log('✓ Formato 8 detectado (BCD):', peso);
    // Solo mostrar advertencia si parece contener datos de peso (tiene dígitos)
    if (/\d/.test(dataStr) && dataStr.length > 2) {
      console.log('⚠️  No se pudo extraer peso de:', JSON.stringify(dataStr), '| Hex:', Buffer.from(data).toString('hex'));
    }
          }
        }
      } catch (e) {}
    }
    
    console.log('❌ No se pudo extraer peso de:', JSON.stringify(dataStr), '| Hex:', Buffer.from(data).toString('hex'));
    return null;
    
  } catch (error) {
    console.error('❌ Error procesando datos:', error);
    return null;
  }
}

// ==================== ENDPOINTS API ====================

/**
 * GET /api/bascula/status
 * Verificar estado de conexión de la báscula
 */
app.get('/api/bascula/status', (req, res) => {
  res.json({
    conectado: conectado,
    puerto: PUERTO_CONFIG.path,
    baudRate: PUERTO_CONFIG.baudRate,
    ultimaLectura: ultimaLectura.timestamp,
    ultimoError: ultimoError,
    intentandoReconectar: intentandoReconectar,
    reconexionAutomatica: reconexionAutomatica,
    configuracion: PUERTO_CONFIG
  });
});

/**
 * GET /api/bascula/peso
 * Obtener el peso actual de la báscula
 */
app.get('/api/bascula/peso', (req, res) => {
  if (!conectado) {
    return res.status(503).json({
      success: false,
      error: 'Báscula no conectada',
      peso: 0
    });
  }

  res.json({
    success: true,
    peso: ultimaLectura.peso,
    unidad: ultimaLectura.unidad,
    estable: ultimaLectura.estable,
    timestamp: ultimaLectura.timestamp
  });
});

/**
 * GET /api/bascula/debug
 * Obtener datos RAW para diagnóstico
 */
app.get('/api/bascula/debug', (req, res) => {
  res.json({
    success: true,
    conectado: conectado,
    ultimosRegistros: datosRawBuffer.slice(-10),
    ultimosRawCompleto: datosRawSinProcesar.slice(-10),
    totalRegistros: datosRawBuffer.length,
    totalRawCompleto: datosRawSinProcesar.length,
    configuracion: PUERTO_CONFIG,
    modoParser: modoParser,
    ultimaLectura: ultimaLectura
  });
});

/**
 * POST /api/bascula/limpiar-buffer
 * Limpiar buffer de diagnóstico
 */
app.post('/api/bascula/limpiar-buffer', (req, res) => {
  datosRawBuffer = [];
  datosRawSinProcesar = [];
  res.json({ success: true, mensaje: 'Buffers limpiados' });
});

/**
 * POST /api/bascula/solicitar-peso
 * Enviar comando a la báscula para solicitar peso
 */
app.post('/api/bascula/solicitar-peso', async (req, res) => {
  if (!conectado || !port) {
    return res.status(503).json({
      success: false,
      error: 'Báscula no conectada'
    });
  }

  const { comando } = req.body;
  const comandoEnviar = comando || 'W\r\n'; // Comando por defecto

  try {
    await enviarComandoSeguro(comandoEnviar, 'Endpoint solicitar-peso');
    res.json({
      success: true,
      mensaje: `Comando enviado: ${JSON.stringify(comandoEnviar)}`
    });
  } catch (error) {
    registrarError('Configurar puerto', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**reconexion-automatica
 * Activar/desactivar reconexión automática
 */
app.post('/api/bascula/reconexion-automatica', (req, res) => {
  const { activar } = req.body;
  
  if (typeof activar !== 'boolean') {
    return res.status(400).json({
      success: false,
      error: 'Parámetro "activar" debe ser true o false'
    });
  }
  
  reconexionAutomatica = activar;
  
  res.json({
    success: true,
    mensaje: `Reconexión automática ${activar ? 'activada' : 'desactivada'}`,
    reconexionAutomatica: reconexionAutomatica
  });
});

/**
 * POST /api/bascula/
 * POST /api/bascula/cambiar-parser
 * Cambiar modo de parser (readline, timeout, raw)
 */
app.post('/api/bascula/cambiar-parser', (req, res) => {
  const { modo } = req.body;
  
  if (!['readline', 'timeout', 'raw'].includes(modo)) {
    return res.status(400).json({
      success: false,
      error: 'Modo inválido. Use: readline, timeout, o raw'
    });
  }
  
  modoParser = modo;
  
  // Reconectar con nuevo parser
  cierreIntencional = true;
  if (port && port.isOpen) {
    port.close(() => {
      setTimeout(() => {
        cierreIntencional = false;
        inicializarBascula();
      }, 1000);
    });
  }
  
  res.json({
    success: true,
    mensaje: `Modo parser cambiado a: ${modo}`,
    modoActual: modoParser
  });
});

/**
 * GET /api/bascula/debug
 * Obtener datos RAW para diagnóstico
 */
app.get('/api/bascula/debug', (req, res) => {
  res.json({
    success: true,
    conectado: conectado,
    ultimosRegistros: datosRawBuffer.slice(-10), // Últimos 10 registros
    totalRegistros: datosRawBuffer.length,
    configuracion: PUERTO_CONFIG,
    ultimaLectura: ultimaLectura
  });
});

/**
 * POST /api/bascula/limpiar-buffer
 * Limpiar buffer de diagnóstico
 */
app.post('/api/bascula/limpiar-buffer', (req, res) => {
  datosRawBuffer = [];
  res.json({ success: true, mensaje: 'Buffer limpiado' });
});

/**
 * POST /api/bascula/configurar
 * Cambiar configuración del puerto (puerto COM, baudRate, etc.)
 */
app.post('/api/bascula/configurar', (req, res) => {
  const { path, baudRate, dataBits, parity, stopBits } = req.body;
  
  try {
    cierreIntencional = true;
    // Cerrar conexión actual
    if (port && port.isOpen) {
      port.close();
    }
    
    // Actualizar configuración
    if (path) PUERTO_CONFIG.path = path;
    if (baudRate) PUERTO_CONFIG.baudRate = parseInt(baudRate);
    if (dataBits) PUERTO_CONFIG.dataBits = parseInt(dataBits);
    if (parity) PUERTO_CONFIG.parity = parity;
    if (stopBits) PUERTO_CONFIG.stopBits = parseInt(stopBits);
    
    // Reiniciar con nueva configuración
    setTimeout(() => {
      cierreIntencional = false;
      inicializarBascula();
    }, 1000);
    
    res.json({
      success: true,
      mensaje: 'Configuración actualizada, reconectando...',
      nuevaConfig: PUERTO_CONFIG
    });
  } catch (error) {
    registrarError('Listar puertos', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/bascula/probar-baudrates
 * Probar automáticamente diferentes baudRates
 */
app.post('/api/bascula/probar-baudrates', async (req, res) => {
  res.json({
    success: true,
    mensaje: 'Iniciando prueba de baudRates comunes',
    baudRates: BAUD_RATES_COMUNES
  });
  
  cierreIntencional = true;
  // Cerrar puerto actual
  if (port && port.isOpen) {
    port.close();
  }
  
  // Iniciar proceso de auto-detección
  setTimeout(() => {
    cierreIntencional = false;
    inicializarBascula(true);
  }, 1000);
});

/**
 * POST /api/bascula/tara
 * Enviar comando de tara (cero) a la báscula
 */
app.post('/api/bascula/tara', async (req, res) => {
  if (!conectado || !port) {
    return res.status(503).json({
      success: false,
      error: 'Báscula no conectada'
    });
  }

  try {
    await enviarComandoSeguro('T\r\n', 'Endpoint tara');
    res.json({ success: true, mensaje: 'Comando de tara enviado' });
  } catch (error) {
      registrarError('Endpoint tara', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/bascula/puertos
 * Listar puertos COM disponibles
 */
app.get('/api/bascula/puertos', async (req, res) => {
  try {
    const puertos = await SerialPort.list();
    res.json({
      success: true,
      puertos: puertos.map(p => ({
        path: p.path,
        manufacturer: p.manufacturer,
        serialNumber: p.serialNumber,
        pnpId: p.pnpId
      }))
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/bascula/reconectar
 * Forzar reconexión con la báscula
 */
app.post('/api/bascula/reconectar', (req, res) => {
  cierreIntencional = true;
  if (port && port.isOpen) {
    port.close(() => {
      cierreIntencional = false;
      setTimeout(() => inicializarBascula(), 500);
      res.json({ success: true, mensaje: 'Reconectando...' });
    });
  } else {
    cierreIntencional = false;
    inicializarBascula();
    res.json({ success: true, mensaje: 'Intentando conectar...' });
  }
});

// Endpoint raíz
app.get('/', (req, res) => {
  res.json({
    nombre: 'API Báscula Digital USB',
    version: '1.0.0',
    endpoints: [
      'GET /api/bascula/status',
      'GET /api/bascula/peso',
      'GET /api/bascula/puertos',
      'POST /api/bascula/tara',
      'POST /api/bascula/reconectar'
    ]
  });
});

// Iniciar servidor
app.listen(PORT, () => {
  console.log(`🚀 API Báscula iniciada en http://localhost:${PORT}`);
  console.log(`📡 Intentando conectar con báscula en ${PUERTO_CONFIG.path}...`);
  inicializarBascula();
});

// ============================================================================
// MANEJO DE CIERRE LIMPIO DEL PUERTO
// ============================================================================

/**
 * Cerrar puerto de forma síncrona (para cierres de emergencia)
 */
function cerrarPuertoSincrono() {
  if (port && port.isOpen) {
    try {
      console.log('⚡ Forzando cierre síncrono del puerto...');
      port.close();
      port = null;
      console.log('✓ Puerto cerrado síncronamente');
    } catch (e) {
      registrarError('Cerrar puerto síncrono', e);
      port = null;
    }
  }
}

/**
 * Cerrar aplicación de forma segura
 */
async function cerrarAplicacion(signal) {
  console.log(`\n⏹️  Señal ${signal} recibida. Cerrando aplicación...`);
  
  // Desactivar reconexión automática
  reconexionAutomatica = false;
  cierreIntencional = true;
  
  try {
    await Promise.race([
      cerrarPuertoSeguro(),
      new Promise((resolve) => setTimeout(() => {
        console.log('⏱️  Timeout alcanzado, forzando cierre...');
        cerrarPuertoSincrono();
        resolve();
      }, 2000))
    ]);
    console.log('✓ Puerto serial liberado correctamente');
  } catch (error) {
    registrarError('Cerrar aplicación', error);
    cerrarPuertoSincrono();
  }
  
  console.log('👋 API cerrada correctamente\n');
  process.exit(0);
}

// Capturar Ctrl+C en Windows/Linux
process.on('SIGINT', () => {
  cerrarAplicacion('SIGINT');
});

// Capturar cierre de terminal
process.on('SIGTERM', () => {
  cerrarAplicacion('SIGTERM');
});

// Capturar cierre de ventana en Windows
process.on('SIGHUP', () => {
  cerrarAplicacion('SIGHUP');
});

// Específico para Windows: cerrar ventana de consola
process.on('exit', (code) => {
  console.log(`\n🚪 Proceso terminando (código ${code})...`);
  cerrarPuertoSincrono();
});

// Antes de que termine el proceso
process.on('beforeExit', (code) => {
  console.log(`\n⚠️  BeforeExit (código ${code})...`);
  cerrarPuertoSincrono();
});

// Capturar errores no manejados
process.on('uncaughtException', (error) => {
  registrarError('uncaughtException', error);
  console.error('❌ Error no manejado:', error);
  cerrarPuertoSincrono();
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  const detalle = reason instanceof Error ? reason : new Error(String(reason));
  registrarError('unhandledRejection', detalle);
  console.error('❌ Promise rechazada no manejada:', reason);
  cerrarPuertoSincrono();
  process.exit(1);
});
