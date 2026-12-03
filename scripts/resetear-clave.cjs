// Restablece la contraseña de una cuenta de QUBIRA directamente en la base de datos.
// Uso: powershell -File scripts\resetear-clave.ps1 -Usuario admin
// La contraseña llega por la entrada estándar (nunca como argumento ni en el historial).
const path = require('path');
const api = path.join(__dirname, '..');
require(path.join(api, 'node_modules', 'dotenv')).config({ path: path.join(api, '.env') });
const { Pool } = require(path.join(api, 'node_modules', 'pg'));
const bcrypt = require(path.join(api, 'node_modules', 'bcryptjs'));

const usuario = process.argv[2];
let entrada = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { entrada += d; });
process.stdin.on('end', async () => {
  const clave = entrada.replace(/\r?\n$/, '');
  if (!usuario) return fallar('Falta el nombre de usuario.');
  if (clave.length < 10 || !/[A-Za-z]/.test(clave) || !/[0-9]/.test(clave)) {
    return fallar('La contraseña debe tener al menos 10 caracteres, con letras y números.');
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query('SELECT id, username FROM usuarios WHERE username = $1', [usuario]);
    if (!rows.length) return fallar(`No existe la cuenta "${usuario}".`, pool);
    const id = rows[0].id;
    const hash = await bcrypt.hash(clave, 12);
    await pool.query(
      `UPDATE usuarios SET password_hash = $1, intentos_fallidos = 0, bloqueada_hasta = NULL,
              totp_failed_attempts = 0, totp_lockout_count = 0 WHERE id = $2`, [hash, id]);
    const { rowCount } = await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [id]);
    console.log(`Contraseña de "${usuario}" restablecida. Bloqueos limpiados y ${rowCount} sesión(es) cerrada(s).`);
  } catch (e) {
    return fallar('Error: ' + e.message, pool);
  }
  await pool.end();
});

async function fallar(msg, pool) {
  console.error(msg);
  if (pool) await pool.end();
  process.exit(1);
}
