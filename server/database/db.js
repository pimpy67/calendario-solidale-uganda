/**
 * Database.js - Gestione SQLite per le donazioni
 */

const Database = require('better-sqlite3');
const path = require('path');

// Percorso database
const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'calendario.db');

let db;

/**
 * Inizializza il database e crea le tabelle
 */
function init() {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');

    // Crea tabella donazioni
    db.exec(`
        CREATE TABLE IF NOT EXISTS donations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            day INTEGER NOT NULL,
            month INTEGER NOT NULL,
            year INTEGER NOT NULL,
            donor_name VARCHAR(100),
            is_anonymous BOOLEAN DEFAULT 0,
            amount DECIMAL(10,2) DEFAULT 50.00,
            payment_id VARCHAR(100),
            payment_status VARCHAR(20) DEFAULT 'pending',
            email VARCHAR(255),
            phone VARCHAR(50),
            message TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(day, month, year)
        )
    `);

    // Aggiungi colonne gift card (se non esistono)
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN is_gift BOOLEAN DEFAULT 0`);
    } catch (e) { /* colonna gia esistente */ }
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN gift_recipient_name VARCHAR(100)`);
    } catch (e) { /* colonna gia esistente */ }
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN gift_card_design VARCHAR(50) DEFAULT 'card1'`);
    } catch (e) { /* colonna gia esistente */ }

    // Aggiungi colonna tracciamento invio gift card schedulata (se non esiste)
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN gift_card_scheduled_sent_at DATETIME`);
    } catch (e) { /* colonna gia esistente */ }

    // Aggiungi colonne dati donatore (se non esistono)
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN donor_surname VARCHAR(100)`);
    } catch (e) { /* colonna gia esistente */ }
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN donor_cf VARCHAR(16)`);
    } catch (e) { /* colonna gia esistente */ }
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN donor_email VARCHAR(255)`);
    } catch (e) { /* colonna gia esistente */ }

    // Aggiungi colonna stripe_session_id (se non esiste)
    try {
        db.exec(`ALTER TABLE donations ADD COLUMN stripe_session_id VARCHAR(200)`);
    } catch (e) { /* colonna gia esistente */ }

    // Registro invii email (esito di ogni invio, per verifica e recupero)
    db.exec(`
        CREATE TABLE IF NOT EXISTS email_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            donation_id INTEGER,
            tipo VARCHAR(100) NOT NULL,
            destinatario VARCHAR(255),
            esito VARCHAR(10) NOT NULL,
            errore TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Gift card di Natale (20 €): tabella separata dalle adozioni, nessun vincolo sul giorno
    db.exec(`
        CREATE TABLE IF NOT EXISTS natale_gift_cards (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            payment_id VARCHAR(100) UNIQUE NOT NULL,
            stripe_session_id VARCHAR(200),
            amount INTEGER NOT NULL,
            donor_name VARCHAR(100),
            donor_email VARCHAR(255),
            recipient_name VARCHAR(100) NOT NULL,
            recipient_email VARCHAR(255) NOT NULL,
            message TEXT,
            card_design VARCHAR(20) DEFAULT 'card1',
            payment_status VARCHAR(20) DEFAULT 'pending',
            delivery_at VARCHAR(30) NOT NULL,
            email_sent_at DATETIME,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            paid_at DATETIME
        )
    `);

    // Migrazione: metodo di pagamento delle gift card di Natale ('stripe' o 'cash', dal mercatino)
    const nataleColumns = db.prepare('PRAGMA table_info(natale_gift_cards)').all();
    if (!nataleColumns.some(c => c.name === 'payment_method')) {
        db.exec("ALTER TABLE natale_gift_cards ADD COLUMN payment_method VARCHAR(20) DEFAULT 'stripe'");
    }
    // Codice fiscale di chi regala, per la ricevuta fiscale (solo pagamenti online, non i contanti)
    if (!nataleColumns.some(c => c.name === 'donor_cf')) {
        db.exec('ALTER TABLE natale_gift_cards ADD COLUMN donor_cf VARCHAR(16)');
    }

    // Migrazione: telefono del destinatario, canali scelti da chi regala, consenso privacy e invio WhatsApp
    const nataleContactColumns = {
        recipient_phone: 'VARCHAR(30)',
        send_email: 'INTEGER DEFAULT 1',
        send_whatsapp: 'INTEGER DEFAULT 0',
        privacy_consent_at: 'DATETIME',
        // Iscrizione facoltativa a newsletter e Calendario dell'Avvento (data del consenso, null = non iscritto)
        newsletter_consent_at: 'DATETIME',
        whatsapp_sent_at: 'DATETIME',
        email_at: 'VARCHAR(30)'
    };
    for (const [name, type] of Object.entries(nataleContactColumns)) {
        if (!nataleColumns.some(c => c.name === name)) {
            db.exec(`ALTER TABLE natale_gift_cards ADD COLUMN ${name} ${type}`);
        }
    }
    // Migrazione: canale di provenienza dell'acquisto (parametro ?da= dei link: fb, ig-storia, email...)
    if (!nataleColumns.some(c => c.name === 'canale')) {
        db.exec('ALTER TABLE natale_gift_cards ADD COLUMN canale VARCHAR(20)');
    }
    // Le gift card create prima dello spostamento hanno un solo orario: email e apertura coincidono
    db.exec('UPDATE natale_gift_cards SET email_at = delivery_at WHERE email_at IS NULL');

    // Crea indici per performance
    db.exec(`
        CREATE INDEX IF NOT EXISTS idx_donations_date ON donations(year, month, day);
        CREATE INDEX IF NOT EXISTS idx_donations_status ON donations(payment_status);
    `);

    console.log('Database inizializzato:', DB_PATH);
}

/**
 * Ottieni tutte le donazioni di un anno
 */
function getDonationsByYear(year) {
    const stmt = db.prepare(`
        SELECT * FROM donations
        WHERE year = ? AND payment_status IN ('completed', 'pending')
        ORDER BY month, day
    `);
    return stmt.all(year);
}

/**
 * Ottieni donazioni di un mese specifico
 */
function getDonationsByMonth(year, month) {
    const stmt = db.prepare(`
        SELECT * FROM donations
        WHERE year = ? AND month = ? AND payment_status IN ('completed', 'pending')
        ORDER BY day
    `);
    return stmt.all(year, month);
}

/**
 * Ottieni una singola donazione
 */
function getDonationById(id) {
    const stmt = db.prepare('SELECT * FROM donations WHERE id = ?');
    return stmt.get(id);
}

/**
 * Verifica se un giorno e gia adottato
 */
function isDayAdopted(day, month, year) {
    const stmt = db.prepare(`
        SELECT id FROM donations
        WHERE day = ? AND month = ? AND year = ?
        AND payment_status IN ('completed', 'pending')
    `);
    return stmt.get(day, month, year) !== undefined;
}

/**
 * Crea una nuova donazione
 */
function createDonation(data) {
    // Rimuovi eventuali donazioni cancellate per questo giorno
    // (evita UNIQUE constraint violation che blocca ri-prenotazioni)
    db.prepare(`
        DELETE FROM donations WHERE day = ? AND month = ? AND year = ? AND payment_status = 'cancelled'
    `).run(data.day, data.month, data.year);

    const stmt = db.prepare(`
        INSERT INTO donations (day, month, year, donor_name, donor_surname, donor_cf, donor_email, is_anonymous, amount, payment_id, payment_status, is_gift, gift_recipient_name, gift_card_design, email, message)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
        data.day,
        data.month,
        data.year,
        data.donor_name,
        data.donor_surname || null,
        data.donor_cf || null,
        data.donor_email || null,
        data.is_anonymous ? 1 : 0,
        data.amount || 50.00,
        data.payment_id,
        data.is_gift ? 1 : 0,
        data.gift_recipient_name || null,
        data.gift_card_design || 'card1',
        data.email || null,
        data.message || null
    );

    return {
        id: result.lastInsertRowid,
        ...data,
        amount: data.amount || 50.00,
        payment_status: 'pending'
    };
}

/**
 * Aggiorna lo stato di un pagamento
 */
function updatePaymentStatus(id, status, paymentId = null) {
    const stmt = db.prepare(`
        UPDATE donations
        SET payment_status = ?, payment_id = COALESCE(?, payment_id), updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `);
    return stmt.run(status, paymentId, id);
}

/**
 * Conferma un pagamento
 */
function confirmPayment(id) {
    return updatePaymentStatus(id, 'completed');
}

/**
 * Cancella un pagamento (timeout o fallito)
 */
function cancelPayment(id) {
    return updatePaymentStatus(id, 'cancelled');
}

/**
 * Ottieni statistiche generali
 */
function getStats(year = null) {
    let query = `
        SELECT
            COUNT(*) as total_donations,
            SUM(CASE WHEN payment_status = 'completed' THEN 1 ELSE 0 END) as completed_donations,
            SUM(CASE WHEN payment_status = 'completed' THEN amount ELSE 0 END) as total_raised,
            SUM(CASE WHEN payment_status = 'pending' THEN 1 ELSE 0 END) as pending_donations
        FROM donations
    `;

    if (year) {
        query += ' WHERE year = ?';
        const stmt = db.prepare(query);
        return stmt.get(year);
    }

    const stmt = db.prepare(query);
    return stmt.get();
}

/**
 * Ottieni statistiche per mese
 */
function getStatsByMonth(year) {
    const stmt = db.prepare(`
        SELECT
            month,
            COUNT(*) as total,
            SUM(CASE WHEN payment_status = 'completed' THEN 1 ELSE 0 END) as completed,
            SUM(CASE WHEN payment_status = 'completed' THEN amount ELSE 0 END) as raised
        FROM donations
        WHERE year = ?
        GROUP BY month
        ORDER BY month
    `);
    return stmt.all(year);
}

/**
 * Ottieni ultime donazioni
 */
function getRecentDonations(limit = 10) {
    const stmt = db.prepare(`
        SELECT * FROM donations
        WHERE payment_status = 'completed'
        ORDER BY updated_at DESC
        LIMIT ?
    `);
    return stmt.all(limit);
}

/**
 * Esporta tutte le donazioni (per CSV)
 */
function exportDonations(year = null) {
    let query = `
        SELECT
            id, day, month, year,
            CASE WHEN is_anonymous = 1 THEN 'Anonimo' ELSE donor_name END as donor_name,
            CASE WHEN is_anonymous = 1 THEN '' ELSE COALESCE(donor_surname, '') END as donor_surname,
            CASE WHEN is_anonymous = 1 THEN '' ELSE COALESCE(donor_cf, '') END as donor_cf,
            CASE WHEN is_anonymous = 1 THEN '' ELSE COALESCE(donor_email, '') END as donor_email,
            amount, payment_status, payment_id, created_at
        FROM donations
        WHERE payment_status = 'completed'
    `;

    if (year) {
        query += ' AND year = ?';
        query += ' ORDER BY month, day';
        const stmt = db.prepare(query);
        return stmt.all(year);
    }

    query += ' ORDER BY year, month, day';
    const stmt = db.prepare(query);
    return stmt.all();
}

/**
 * Ottieni donazioni regalo da inviare oggi (giorno e mese coincidono con oggi)
 */
function getRomeDate() {
    // Data di oggi nel fuso del calendario, come il cron (Europe/Rome)
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Rome',
        year: 'numeric',
        day: 'numeric',
        month: 'numeric'
    }).formatToParts(new Date());
    return {
        year: Number(parts.find(p => p.type === 'year').value),
        month: Number(parts.find(p => p.type === 'month').value),
        day: Number(parts.find(p => p.type === 'day').value)
    };
}

/**
 * Ottieni donazioni regalo da inviare oggi (giorno e mese coincidono con oggi, anno corrente)
 */
function getGiftDonationsForToday() {
    const today = getRomeDate();
    const stmt = db.prepare(`
        SELECT * FROM donations
        WHERE is_gift = 1
        AND payment_status = 'completed'
        AND year = ?
        AND day = ?
        AND month = ?
        AND gift_card_scheduled_sent_at IS NULL
    `);
    return stmt.all(today.year, today.day, today.month);
}

/**
 * Ottieni donazioni personali (non regalo) il cui giorno adottato è oggi, anno corrente.
 * Il donante deve avere un'email e non essere anonimo.
 */
function getPersonalDonationsForToday() {
    const today = getRomeDate();
    const stmt = db.prepare(`
        SELECT * FROM donations
        WHERE is_gift = 0
        AND payment_status = 'completed'
        AND is_anonymous = 0
        AND donor_email IS NOT NULL
        AND donor_email <> ''
        AND year = ?
        AND day = ?
        AND month = ?
        AND gift_card_scheduled_sent_at IS NULL
    `);
    return stmt.all(today.year, today.day, today.month);
}

/**
 * Copia consistente del database in un file (sicura anche mentre l'app scrive)
 */
function backupDatabase(destPath) {
    return db.backup(destPath);
}

/**
 * Registra l'esito di un invio email
 */
function logEmail({ donation_id, tipo, destinatario, esito, errore }) {
    db.prepare(`
        INSERT INTO email_log (donation_id, tipo, destinatario, esito, errore)
        VALUES (?, ?, ?, ?, ?)
    `).run(donation_id ?? null, tipo, destinatario ?? null, esito, errore ?? null);
}

/**
 * Invii falliti negli ultimi giorni
 */
function getEmailFailures(sinceDays = 7) {
    return db.prepare(`
        SELECT * FROM email_log
        WHERE esito = 'errore' AND created_at >= datetime('now', ?)
        ORDER BY created_at DESC
    `).all(`-${sinceDays} days`);
}

/**
 * Invii falliti di un certo tipo negli ultimi giorni che non sono mai andati a buon fine
 * per la stessa donazione e destinatario
 */
function getRetryableFailures(tipi, sinceDays = 3) {
    const placeholders = tipi.map(() => '?').join(', ');
    return db.prepare(`
        SELECT f.* FROM email_log f
        WHERE f.esito = 'errore'
        AND f.tipo IN (${placeholders})
        AND f.created_at >= datetime('now', ?)
        AND NOT EXISTS (
            SELECT 1 FROM email_log ok
            WHERE ok.donation_id IS f.donation_id
            AND ok.tipo = f.tipo
            AND ok.destinatario IS f.destinatario
            AND ok.esito = 'ok'
            AND ok.created_at >= f.created_at
        )
        ORDER BY f.created_at
    `).all(...tipi, `-${sinceDays} days`);
}

/**
 * Data del calendario (Europe/Rome) in cui è stato registrato il pagamento di una donazione.
 * created_at è in UTC (CURRENT_TIMESTAMP di SQLite).
 */
function romeDayOfTimestamp(utcTimestamp) {
    if (!utcTimestamp) return null;
    const date = new Date(utcTimestamp.replace(' ', 'T') + 'Z');
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Rome',
        year: 'numeric',
        day: 'numeric',
        month: 'numeric'
    }).formatToParts(date);
    const get = type => Number(parts.find(p => p.type === type).value);
    return { year: get('year'), month: get('month'), day: get('day') };
}

/**
 * Donazione personale pagata lo stesso giorno dell'adozione, dopo l'invio delle 08:00:
 * la conferma con la gift card è già partita al pagamento, quindi il promemoria
 * di quel giorno non può più essere «mancato».
 */
function isPersonalPaidOnAdoptionDay(donation, adoptedDay) {
    if (donation.is_gift) return false;
    const paid = romeDayOfTimestamp(donation.created_at);
    return !!paid && paid.year === adoptedDay.year && paid.month === adoptedDay.month && paid.day === adoptedDay.day;
}

/**
 * Donazioni con data adottata negli ultimi N giorni per cui il promemoria non risulta inviato
 */
function getMissedReminders(sinceDays = 3) {
    const today = getRomeDate();
    const base = Date.UTC(today.year, today.month - 1, today.day);
    const missed = [];
    for (let i = 1; i <= sinceDays; i++) {
        const d = new Date(base - i * 86400000);
        const adoptedDay = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
        const rows = db.prepare(`
            SELECT * FROM donations
            WHERE payment_status = 'completed'
            AND year = ? AND month = ? AND day = ?
            AND gift_card_scheduled_sent_at IS NULL
            AND (is_gift = 1 OR (is_anonymous = 0 AND donor_email IS NOT NULL AND donor_email <> ''))
        `).all(adoptedDay.year, adoptedDay.month, adoptedDay.day);
        missed.push(...rows.filter(row => !isPersonalPaidOnAdoptionDay(row, adoptedDay)));
    }
    return missed;
}

/**
 * Segna la gift card schedulata come inviata
 */
function markGiftCardScheduledSent(id) {
    const stmt = db.prepare(`
        UPDATE donations SET gift_card_scheduled_sent_at = CURRENT_TIMESTAMP WHERE id = ?
    `);
    return stmt.run(id);
}

/**
 * Trova una donazione tramite payment_id (UUID pubblico)
 */
function getDonationByPaymentId(paymentId) {
    const stmt = db.prepare('SELECT * FROM donations WHERE payment_id = ?');
    return stmt.get(paymentId);
}

/**
 * Crea una donazione già confermata (completed) direttamente dal webhook Stripe
 * Non passa per lo stato pending
 */
function createCompletedDonation(data) {
    const stmt = db.prepare(`
        INSERT INTO donations (day, month, year, donor_name, donor_surname, donor_cf, donor_email, is_anonymous, amount, payment_id, payment_status, is_gift, gift_recipient_name, gift_card_design, email, message, stripe_session_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
        data.day,
        data.month,
        data.year,
        data.donor_name || null,
        data.donor_surname || null,
        data.donor_cf || null,
        data.donor_email || null,
        data.is_anonymous ? 1 : 0,
        50.00,
        data.payment_id,
        data.is_gift ? 1 : 0,
        data.gift_recipient_name || null,
        data.gift_card_design || 'card1',
        data.email || null,
        data.message || null,
        data.stripe_session_id || null
    );

    return {
        id: result.lastInsertRowid,
        ...data,
        amount: 50.00,
        payment_status: 'completed'
    };
}

/**
 * Gift card di Natale già pagata con questa sessione Stripe (la sessione che l'ha completata).
 * Serve al controllo notturno: un pagamento di gift card non è una donazione.
 */
function getPaidNataleGiftCardBySessionId(sessionId) {
    return db.prepare("SELECT id FROM natale_gift_cards WHERE payment_status = 'completed' AND stripe_session_id = ?").get(sessionId) || null;
}

/**
 * Trova una donazione tramite stripe_session_id
 */
function getDonationBySessionId(sessionId) {
    const stmt = db.prepare('SELECT * FROM donations WHERE stripe_session_id = ?');
    return stmt.get(sessionId);
}

/**
 * Cancella le donazioni pending più vecchie di X minuti
 * Evita che giorni rimangano bloccati se il pagamento non viene completato
 */
function cancelStalePendingDonations(olderThanMinutes = 120) {
    const stmt = db.prepare(`
        UPDATE donations
        SET payment_status = 'cancelled', updated_at = CURRENT_TIMESTAMP
        WHERE payment_status = 'pending'
        AND created_at <= datetime('now', '-' || ? || ' minutes')
    `);
    const result = stmt.run(olderThanMinutes);
    return result.changes;
}

/**
 * Cancella tutte le donazioni (reset database)
 */
function clearAllDonations() {
    const info = db.prepare('DELETE FROM donations').run();
    return info.changes;
}

/**
 * Chiudi connessione database
 */
function close() {
    if (db) {
        db.close();
    }
}

/**
 * Crea una gift card di Natale in attesa di pagamento
 */
function createNataleGiftCard(data) {
    const stmt = db.prepare(`
        INSERT INTO natale_gift_cards (payment_id, amount, donor_name, donor_email, donor_cf, recipient_name, recipient_email, message, card_design, delivery_at, email_at, recipient_phone, send_email, send_whatsapp, privacy_consent_at, newsletter_consent_at, canale, payment_method)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
        data.payment_id, data.amount, data.donor_name, data.donor_email, data.donor_cf || null,
        data.recipient_name, data.recipient_email, data.message, data.card_design, data.delivery_at, data.email_at,
        data.recipient_phone, data.send_email, data.send_whatsapp, data.privacy_consent_at, data.newsletter_consent_at || null,
        data.canale || null, data.payment_method || 'stripe'
    );
    return info.lastInsertRowid;
}

// Canale mostrato nei conteggi: i contanti vengono dal mercatino, chi non ha un canale è arrivato "diretto"
const CANALE_SQL = "COALESCE(canale, CASE WHEN payment_method IN ('cash', 'pos') THEN 'mercatino' ELSE 'diretto' END)";

/**
 * Gift card di Natale pagate, raggruppate per canale di provenienza
 */
function countNataleGiftCardsByCanale() {
    return db.prepare(`
        SELECT ${CANALE_SQL} AS canale, COUNT(*) AS n, SUM(amount) AS totale
        FROM natale_gift_cards
        WHERE payment_status = 'completed'
        GROUP BY 1
        ORDER BY n DESC
    `).all();
}

/**
 * Gift card di Natale pagate, per l'export dell'amministrazione
 */
function exportNataleGiftCards() {
    return db.prepare(`
        SELECT id, paid_at, amount, payment_method, ${CANALE_SQL} AS canale, card_design,
               donor_name, donor_email, donor_cf, recipient_name, send_email, send_whatsapp
        FROM natale_gift_cards
        WHERE payment_status = 'completed'
        ORDER BY paid_at
    `).all();
}

/**
 * Associa la sessione Stripe alla gift card di Natale
 */
function setNataleGiftCardSession(id, sessionId) {
    db.prepare('UPDATE natale_gift_cards SET stripe_session_id = ? WHERE id = ?').run(sessionId, id);
}

/**
 * Segna come pagata la gift card di Natale della sessione Stripe.
 * La stessa card può avere più sessioni (QR al banchetto, poi link "paga dopo"): se la sessione
 * pagata non è l'ultima salvata, la card si trova con il suo id nei metadati.
 * Ritorna la riga aggiornata, oppure null se già pagata o inesistente (webhook duplicato).
 */
function completeNataleGiftCardBySession(sessionId, nataleId) {
    const info = db.prepare(`
        UPDATE natale_gift_cards
        SET payment_status = 'completed', paid_at = CURRENT_TIMESTAMP, stripe_session_id = ?
        WHERE (stripe_session_id = ? OR id = ?) AND payment_status = 'pending'
    `).run(sessionId, sessionId, Number(nataleId) || -1);
    if (info.changes === 0) return null;
    return db.prepare('SELECT * FROM natale_gift_cards WHERE stripe_session_id = ?').get(sessionId);
}

/**
 * Gift card di Natale con il suo identificativo pubblico, in qualunque stato (per il link "paga dopo")
 */
function getNataleGiftCardForPayment(paymentId) {
    return db.prepare('SELECT * FROM natale_gift_cards WHERE payment_id = ?').get(paymentId);
}

/**
 * Gift card di Natale in attesa di pagamento con link o bonifico (le promesse del mercatino)
 */
function getPendingNataleGiftCards() {
    return db.prepare(`
        SELECT * FROM natale_gift_cards
        WHERE payment_status = 'pending' AND payment_method IN ('link', 'bonifico')
        ORDER BY id
    `).all();
}

/**
 * Segna come pagata a mano una promessa (bonifico arrivato, o link pagato fuori da Stripe).
 * Ritorna la riga aggiornata, oppure null se non è una promessa in attesa.
 */
function markNataleGiftCardPaid(id) {
    const info = db.prepare(`
        UPDATE natale_gift_cards SET payment_status = 'completed', paid_at = CURRENT_TIMESTAMP
        WHERE id = ? AND payment_status = 'pending' AND payment_method IN ('link', 'bonifico')
    `).run(id);
    if (info.changes === 0) return null;
    return db.prepare('SELECT * FROM natale_gift_cards WHERE id = ?').get(id);
}

/**
 * Annulla una promessa non pagata: la card non verrà mai consegnata
 */
function cancelNataleGiftCard(id) {
    return db.prepare(`
        UPDATE natale_gift_cards SET payment_status = 'cancelled'
        WHERE id = ? AND payment_status = 'pending' AND payment_method IN ('link', 'bonifico')
    `).run(id).changes;
}

/**
 * Conta le gift card di Natale pagate
 */
function countNataleGiftCards() {
    return db.prepare("SELECT COUNT(*) AS n FROM natale_gift_cards WHERE payment_status = 'completed'").get().n;
}

/**
 * Gift card di Natale pagate, il cui invio al destinatario è scaduto e non ancora partito.
 * email_at è in ISO UTC: il confronto come stringa è corretto perché il formato è fisso.
 */
function getDueNataleGiftCards(nowIso) {
    return db.prepare(`
        SELECT * FROM natale_gift_cards
        WHERE payment_status = 'completed' AND email_sent_at IS NULL AND email_at <= ?
            AND send_email = 1 AND recipient_email != ''
        ORDER BY email_at
    `).all(nowIso);
}

/**
 * Gift card di Natale da inviare su WhatsApp dal mercatino o dalla lista di invio, in ordine di vendita
 */
function getNataleWhatsappList() {
    return db.prepare(`
        SELECT * FROM natale_gift_cards
        WHERE payment_status = 'completed' AND send_whatsapp = 1 AND recipient_phone != ''
        ORDER BY id
    `).all();
}

/**
 * Segna come inviata su WhatsApp una gift card di Natale. Non sovrascrive la data del primo invio.
 */
function markNataleWhatsappSent(id) {
    return db.prepare(`
        UPDATE natale_gift_cards SET whatsapp_sent_at = COALESCE(whatsapp_sent_at, CURRENT_TIMESTAMP)
        WHERE id = ? AND send_whatsapp = 1 AND recipient_phone != ''
    `).run(id).changes;
}

/**
 * Prenota l'invio di una gift card: ritorna false se è già stata presa da un'altra esecuzione.
 */
function claimNataleGiftCard(id) {
    const info = db.prepare(`
        UPDATE natale_gift_cards SET email_sent_at = CURRENT_TIMESTAMP
        WHERE id = ? AND email_sent_at IS NULL
    `).run(id);
    return info.changes === 1;
}

/**
 * Annulla la prenotazione se l'invio fallisce, così il giro successivo riprova.
 */
function releaseNataleGiftCard(id) {
    db.prepare('UPDATE natale_gift_cards SET email_sent_at = NULL WHERE id = ?').run(id);
}

/**
 * Ritorna una gift card di Natale pagata tramite il suo identificativo pubblico (payment_id)
 */
function getNataleGiftCardByPaymentId(paymentId) {
    return db.prepare("SELECT * FROM natale_gift_cards WHERE payment_id = ? AND payment_status = 'completed'").get(paymentId);
}

/**
 * Gift card di Natale venduta al mercatino, già pagata in contanti o con il POS del banchetto.
 * La consegna segue la stessa regola delle altre: parte all'orario di consegna dal job natale.
 */
function createCashNataleGiftCard(data) {
    const info = db.prepare(`
        INSERT INTO natale_gift_cards (payment_id, amount, donor_name, donor_email, donor_cf, recipient_name, recipient_email, message, card_design, delivery_at, email_at, recipient_phone, send_email, send_whatsapp, privacy_consent_at, newsletter_consent_at, payment_status, payment_method, paid_at, canale)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, 'mercatino')
    `).run(
        data.payment_id, data.amount, data.donor_name, data.donor_email, data.donor_cf || null,
        data.recipient_name, data.recipient_email, data.message, data.card_design, data.delivery_at, data.email_at,
        data.recipient_phone, data.send_email, data.send_whatsapp, data.privacy_consent_at, data.newsletter_consent_at || null,
        data.payment_method === 'pos' ? 'pos' : 'cash', data.paid_at
    );
    return db.prepare('SELECT * FROM natale_gift_cards WHERE id = ?').get(info.lastInsertRowid);
}

/**
 * Gift card di Natale del mercatino di oggi (fuso di Roma), dalla più recente:
 * pagate in contanti o POS, pagate con il QR, e promesse (link o bonifico) ancora in attesa o già pagate.
 */
function getMercatinoNataleGiftCardsToday() {
    const today = getRomeDate();
    const rows = db.prepare(`
        SELECT * FROM natale_gift_cards
        WHERE (payment_method IN ('cash', 'pos') OR canale = 'mercatino')
            AND (payment_status = 'completed' OR payment_method IN ('link', 'bonifico'))
            AND payment_status != 'cancelled'
        ORDER BY id DESC
        LIMIT 500
    `).all();
    const dayKey = (d) => `${d.year}-${d.month}-${d.day}`;
    return rows.filter(row => {
        // Le promesse non pagate contano dal giorno in cui sono state fatte
        const when = row.paid_at || row.created_at;
        // Date nuove in ISO (con T e Z), date vecchie di SQLite (con spazio, in UTC)
        const paid = new Date(when.includes('T') ? when : when.replace(' ', 'T') + 'Z');
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(paid);
        const get = (type) => Number(parts.find(p => p.type === type).value);
        return dayKey({ year: get('year'), month: get('month'), day: get('day') }) === dayKey(today);
    });
}

module.exports = {
    createCashNataleGiftCard,
    getMercatinoNataleGiftCardsToday,
    getNataleGiftCardForPayment,
    getPendingNataleGiftCards,
    markNataleGiftCardPaid,
    cancelNataleGiftCard,
    getDueNataleGiftCards,
    getNataleWhatsappList,
    markNataleWhatsappSent,
    claimNataleGiftCard,
    releaseNataleGiftCard,
    getNataleGiftCardByPaymentId,
    createNataleGiftCard,
    countNataleGiftCardsByCanale,
    exportNataleGiftCards,
    setNataleGiftCardSession,
    completeNataleGiftCardBySession,
    countNataleGiftCards,
    init,
    getDonationsByYear,
    getDonationsByMonth,
    getDonationById,
    isDayAdopted,
    createDonation,
    updatePaymentStatus,
    confirmPayment,
    cancelPayment,
    getStats,
    getStatsByMonth,
    getRecentDonations,
    exportDonations,
    clearAllDonations,
    getGiftDonationsForToday,
    getPersonalDonationsForToday,
    logEmail,
    getEmailFailures,
    getRetryableFailures,
    getMissedReminders,
    getRomeDate,
    backupDatabase,
    markGiftCardScheduledSent,
    getDonationByPaymentId,
    cancelStalePendingDonations,
    createCompletedDonation,
    getDonationBySessionId,
    getPaidNataleGiftCardBySessionId,
    close
};
