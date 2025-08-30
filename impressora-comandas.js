const firebase = require('firebase/app');
require('firebase/database');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

// Configuração Firebase (mesma do comandas.html)
const firebaseConfig = {
  apiKey: "AIzaSyBFI0ZP912_gq0MVcUMGWTg3kxA6fM7f5A",
  authDomain: "pedeja-db.firebaseapp.com",
  databaseURL: "https://pedeja-db-default-rtdb.firebaseio.com",
  projectId: "pedeja-db",
  storageBucket: "pedeja-db.firebasestorage.app",
  messagingSenderId: "242483912567",
  appId: "1:242483912567:web:8a9f216dcd3f0819b38b72",
  measurementId: "G-J7YC29RBZW"
};

// Inicializar Firebase
firebase.initializeApp(firebaseConfig);
const database = firebase.database();

// Configuração da porta serial para impressora térmica
let printerPort;
const PRINTER_PORT = 'COM3'; // Ajuste conforme sua porta
const PRINTER_BAUDRATE = 9600;

// Comandos ESC/POS para impressão térmica
const ESC = '\x1b';
const GS = '\x1d';
const NEW_LINE = '\n';
const CENTER_ALIGN = ESC + '\x61' + '\x01';
const LEFT_ALIGN = ESC + '\x61' + '\x00';
const CUT_PAPER = GS + '\x56' + '\x00';
const BOLD_ON = ESC + '\x45' + '\x01';
const BOLD_OFF = ESC + '\x45' + '\x00';
const DOUBLE_HEIGHT = ESC + '\x21' + '\x10';
const NORMAL_TEXT = ESC + '\x21' + '\x00';

class ThermalPrinter {
  constructor(portName, baudRate = 9600) {
    this.portName = portName;
    this.baudRate = baudRate;
    this.port = null;
    this.isConnected = false;
  }

  async connect() {
    try {
      this.port = new SerialPort({
        path: this.portName,
        baudRate: this.baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none'
      });

      this.port.on('open', () => {
        console.log(`Impressora conectada em ${this.portName}`);
        this.isConnected = true;
      });

      this.port.on('error', (err) => {
        console.error('Erro na impressora:', err.message);
        this.isConnected = false;
      });

      return new Promise((resolve, reject) => {
        this.port.on('open', resolve);
        this.port.on('error', reject);
      });
    } catch (error) {
      console.error('Erro ao conectar impressora:', error.message);
      this.isConnected = false;
    }
  }

  async print(text) {
    if (!this.isConnected || !this.port) {
      console.error('Impressora não conectada');
      return false;
    }

    return new Promise((resolve, reject) => {
      this.port.write(text, (error) => {
        if (error) {
          console.error('Erro ao imprimir:', error);
          reject(error);
        } else {
          resolve(true);
        }
      });
    });
  }

  async printComanda(comanda) {
    let printText = '';

    // Cabeçalho
    printText += CENTER_ALIGN;
    printText += BOLD_ON + DOUBLE_HEIGHT;
    printText += 'COMANDA' + NEW_LINE + NEW_LINE;
    printText += BOLD_OFF + NORMAL_TEXT;

    // Informações da comanda
    printText += LEFT_ALIGN;
    printText += `ID: ${comanda.id}` + NEW_LINE;
    printText += `Data: ${comanda.dataPedido || new Date().toLocaleString('pt-BR')}` + NEW_LINE;
    printText += `Mesa: ${comanda.mesa || 'N/A'}` + NEW_LINE;
    printText += `Atendente: ${comanda.atendente || 'N/A'}` + NEW_LINE;
    printText += `Anotações: ${comanda.anotacoes || 'N/A'}` + NEW_LINE;
    printText += '--------------------------------' + NEW_LINE;

    // Itens
    printText += BOLD_ON + 'ITENS:' + NEW_LINE + BOLD_OFF;
    
    let total = 0;
    if (comanda.itens && Array.isArray(comanda.itens)) {
      comanda.itens.forEach(item => {
        const nome = item.piece?.nome || item.nome || 'Item';
        const quantidade = item.quantity || item.quantidade || 1;
        const valor = item.piece?.valor || item.valor || 0;
        const subtotal = quantidade * valor;
        
        printText += `${quantidade}x ${nome}` + NEW_LINE;
        printText += `   R$ ${valor.toFixed(2)} = R$ ${subtotal.toFixed(2)}` + NEW_LINE;
        total += subtotal;
      });
    }

    // Produtos adicionais
    printText += NEW_LINE + BOLD_ON + 'PRODUTOS ADICIONAIS:' + NEW_LINE + BOLD_OFF;
    
    // Buscar produtos adicionais no Firebase
    try {
      const addProdutosSnapshot = await database.ref('addprodutos').once('value');
      const addProdutosData = addProdutosSnapshot.val() || {};
      
      Object.entries(addProdutosData).forEach(([key, prod]) => {
        if (prod.comandaKey === comanda.id) {
          const nome = prod.produto?.nome || prod.nome || 'Produto';
          const quantidade = prod.quantidade || 1;
          const valor = prod.produto?.valor || 0;
          const subtotal = quantidade * valor;
          
          printText += `${quantidade}x ${nome}` + NEW_LINE;
          printText += `   R$ ${valor.toFixed(2)} = R$ ${subtotal.toFixed(2)}` + NEW_LINE;
          total += subtotal;
        }
      });
    } catch (error) {
      console.error('Erro ao buscar produtos adicionais:', error);
    }

    // Total
    printText += '--------------------------------' + NEW_LINE;
    printText += BOLD_ON + `TOTAL: R$ ${total.toFixed(2)}` + BOLD_OFF + NEW_LINE;
    printText += NEW_LINE + NEW_LINE;
    printText += CENTER_ALIGN;
    printText += 'Obrigado!' + NEW_LINE;
    printText += NEW_LINE + NEW_LINE + NEW_LINE;
    printText += CUT_PAPER;

    await this.print(printText);
    console.log(`Comanda ${comanda.id} impressa com sucesso!`);
  }

  disconnect() {
    if (this.port && this.port.isOpen) {
      this.port.close();
      this.isConnected = false;
    }
  }
}

// Monitorar novas comandas
class ComandaMonitor {
  constructor(printer) {
    this.printer = printer;
    this.processedComandas = new Set();
  }

  async start() {
    console.log('Iniciando monitoramento de comandas...');
    
    // Buscar comandas já existentes
    await this.loadExistingComandas();
    
    // Configurar listeners para novas comandas
    this.setupListeners();
  }

  async loadExistingComandas() {
    try {
      const snapshot = await database.ref('comandas').once('value');
      const comandas = snapshot.val() || {};
      
      Object.keys(comandas).forEach(key => {
        this.processedComandas.add(key);
      });
      
      console.log(`Carregadas ${this.processedComandas.size} comandas existentes`);
    } catch (error) {
      console.error('Erro ao carregar comandas existentes:', error);
    }
  }

  setupListeners() {
    // Listener para novas comandas
    database.ref('comandas').on('child_added', async (snapshot) => {
      const key = snapshot.key;
      const comanda = snapshot.val();
      
      if (!this.processedComandas.has(key)) {
        console.log(`Nova comanda detectada: ${key}`);
        
        // Adicionar ID à comanda
        comanda.id = key;
        
        // Imprimir comanda
        try {
          await this.printer.printComanda(comanda);
          this.processedComandas.add(key);
        } catch (error) {
          console.error(`Erro ao imprimir comanda ${key}:`, error);
        }
      }
    });

    // Listener para mudanças em comandas
    database.ref('comandas').on('child_changed', async (snapshot) => {
      const key = snapshot.key;
      const comanda = snapshot.val();
      
      console.log(`Comanda alterada: ${key}`);
      
      // Reimprimir comanda atualizada
      comanda.id = key;
      try {
        await this.printer.printComanda(comanda);
      } catch (error) {
        console.error(`Erro ao reimprimir comanda ${key}:`, error);
      }
    });

    console.log('Listeners configurados com sucesso');
  }
}

// Função principal
async function main() {
  const printer = new ThermalPrinter(PRINTER_PORT, PRINTER_BAUDRATE);
  
  try {
    await printer.connect();
    
    const monitor = new ComandaMonitor(printer);
    await monitor.start();
    
    console.log('Sistema de impressão de comandas iniciado com sucesso!');
    
    // Manter o script rodando
    process.on('SIGINT', () => {
      console.log('\nEncerrando...');
      printer.disconnect();
      process.exit(0);
    });
    
  } catch (error) {
    console.error('Erro ao iniciar sistema:', error);
    process.exit(1);
  }
}

// Verificar dependências
try {
  require.resolve('firebase/app');
  require.resolve('serialport');
  main();
} catch (error) {
  console.error('Erro: Dependências não instaladas');
  console.log('Por favor, instale as dependências:');
  console.log('npm install firebase serialport @serialport/parser-readline');
  process.exit(1);
}
