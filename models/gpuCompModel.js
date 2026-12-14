//backend/models/gpuCompModel.js
const { Pool } = require('pg');

// PostgreSQL connection setup
const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT,
});

// Helper function to get the current date in Eastern Time
const getEasternDate = () => {
  const estDate = new Date().toLocaleString('en-US', {
    timeZone: 'America/New_York'
  });

  // Create a new Date object from the EST date string
  const date = new Date(estDate);

  // Format the date as YYYY-MM-DD
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0'); // getMonth() is zero-indexed
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
};

// Read the latest valid price for each GPU/source, never requiring a daily run.
const getGpuInfo = async (source_name = 'ebay') => {
  const today = getEasternDate();
  const query = `
    WITH chosen_sources AS (
      SELECT $2::text AS source_name WHERE $2 <> 'all'
      UNION
      SELECT DISTINCT source_name FROM price_info WHERE $2 = 'all'
      UNION SELECT 'ebay' WHERE $2 = 'all' AND NOT EXISTS (SELECT 1 FROM price_info)
    )
    SELECT g.*, p.price_id, s.source_name, p.date_checked,
           p.price_avg, p.price_med, p.price_best, p.link_best, p.collected_at,
           p.pricing_version, p.seller_count, p.price_reference,
           t.seller_count AS today_seller_count,
           CASE WHEN p.price_id IS NULL THEN 'unavailable'
                WHEN p.date_checked = $1::date THEN 'current'
                ELSE 'stale' END AS price_status,
           ($1::date - p.date_checked) AS price_age_days,
           CASE WHEN t.price_id IS NULL THEN 'missing'
                WHEN t.collection_status IS NOT NULL THEN t.collection_status
                WHEN t.price_med > 0 AND t.price_med < 'Infinity'::real
                  AND t.price_best > 0 AND t.price_best < 'Infinity'::real THEN 'priced'
                ELSE 'unknown' END AS today_collection_status
    FROM gpu_info AS g CROSS JOIN chosen_sources AS s
    LEFT JOIN LATERAL (
      SELECT price_id, date_checked, price_avg, price_med, price_best, link_best, collected_at,
             pricing_version, seller_count, price_reference
      FROM price_info
      WHERE gpu_id = g.gpu_id AND source_name = s.source_name AND date_checked <= $1::date
        -- Once a GPU has moved to the new rules, only fall back to a price
        -- collected under those rules. Legacy rows remain in the history API.
        AND pricing_version = (
          SELECT last_run.pricing_version FROM price_info last_run
          WHERE last_run.gpu_id = g.gpu_id AND last_run.source_name = s.source_name
            AND last_run.date_checked <= $1::date
          ORDER BY last_run.date_checked DESC LIMIT 1
        )
        AND price_med > 0 AND price_med < 'Infinity'::real
        AND price_best > 0 AND price_best < 'Infinity'::real
      ORDER BY date_checked DESC, price_id DESC LIMIT 1
    ) AS p ON true
    LEFT JOIN price_info AS t ON t.gpu_id = g.gpu_id AND t.source_name = s.source_name
      AND t.date_checked = $1::date
    ORDER BY g.gpu_id, s.source_name;
  `;
  const result = await pool.query(query, [today, source_name]);
  return result.rows;
};

const getPriceTsData = async (source_name, gpu_id) => {

  let whereClause = ['date_checked <= $1'];
  let params = [getEasternDate()];

  if (source_name !== 'all') {
    whereClause.push('source_name = $' + (params.length + 1));
    params.push(source_name);
  }

  if (gpu_id !== 'all') {
    whereClause.push('gpu_id = $' + (params.length + 1));
    params.push(gpu_id);
  }

  // Join conditions dynamically
  const whereSQL = whereClause.length > 0 ? 'WHERE ' + whereClause.join(' AND ') : '';

  // Construct the query dynamically
  const query = `
    SELECT price_id, source_name, date_checked, gpu_id,
      CASE WHEN price_avg > 0 AND price_avg < 'Infinity'::real THEN price_avg END AS price_avg,
      CASE WHEN price_med > 0 AND price_med < 'Infinity'::real THEN price_med END AS price_med,
      CASE WHEN price_best > 0 AND price_best < 'Infinity'::real THEN price_best END AS price_best,
      link_best, collection_status, collected_at, eligible_listing_count,
      pricing_version, seller_count, price_reference
    FROM price_info
    ${whereSQL} ORDER BY date_checked, price_id;
  `;

  try {
    const result = await pool.query(query, params);
    return result.rows;
  } catch (error) {
    console.error('Error executing query', error);
    throw error;
  }
};

const getGpuPriceMinMax = async (source_name, column_name, gpu_id) => {
  // Define a whitelist of valid column names
  const validColumns = ['price_avg', 'price_med', 'price_best'];

  // Check if the provided column name is in the whitelist
  if (!validColumns.includes(column_name)) {
    throw new Error('Invalid column name');
  }

  // Exclude unavailable and future prices from range filters.
  let whereClause = ['date_checked <= $1', `${column_name} > 0`, `${column_name} < 'Infinity'::real`];
  let params = [getEasternDate()];

  if (source_name !== 'all') {
    whereClause.push('source_name = $' + (params.length + 1));
    params.push(source_name);
  }

  if (gpu_id !== 'all') {
    whereClause.push('gpu_id = $' + (params.length + 1));
    params.push(gpu_id);
  }

  // Join conditions dynamically
  const whereSQL = whereClause.length > 0 ? 'WHERE ' + whereClause.join(' AND ') : '';

  // Construct the query dynamically using the validated column name
  const query = `
    SELECT MIN(${column_name}) AS min_, MAX(${column_name}) AS max_
    FROM price_info
    ${whereSQL};
  `;

  try {
    const result = await pool.query(query, params);
    return result.rows;
  } catch (error) {
    console.error('Error executing query', error);
    throw error;
  }
};

module.exports = { getGpuInfo, getPriceTsData, getGpuPriceMinMax };
