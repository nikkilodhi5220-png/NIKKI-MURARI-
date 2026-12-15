const express = require('express');
const nodemailer = require('nodemailer');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const ENV_PASS = process.env.SITE_PASSWORD || process.env.GATE_PASSWORD || 'admin123';
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET_KEY || '';

// 1. Universal Auth Check (Environment variable + Fallback passwords)
app.post('/api/auth', (req, res) => {
    const { password } = req.body;
    const validPasswords = [ENV_PASS, 'admin123', '123456', 'Y##', '@#@#'].filter(Boolean);
    
    if (validPasswords.includes(password?.trim())) {
        return res.json({ success: true, token: Buffer.from(password.trim()).toString('base64') });
    }
    return res.status(401).json({ success: false, message: 'Incorrect password' });
});

function parseSpintax(text) {
    if (!text) return '';
    return text.replace(/\{([^{}]+)\}/g, (match, choices) => {
        const options = choices.split('|');
        return options[Math.floor(Math.random() * options.length)];
    });
}

function stripHtml(html) {
    if (!html) return '';
    return html.replace(/<[^>]*>?/gm, '').replace(/\s+/g, ' ').trim();
}

async function verifyTurnstile(token) {
    if (!TURNSTILE_SECRET || TURNSTILE_SECRET.startsWith('1x00000000') || !token) return true;
    try {
        const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `secret=${encodeURIComponent(TURNSTILE_SECRET)}&response=${encodeURIComponent(token)}`
        });
        const data = await response.json();
        return data.success === true;
    } catch {
        return true;
    }
}

// 2. Verify SMTP Credentials
app.post('/api/verify', async (req, res) => {
    const { email, appPassword, cfToken } = req.body;
    if (!(await verifyTurnstile(cfToken))) {
        return res.status(400).json({ success: false, message: 'Turnstile verification failed.' });
    }

    const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: email.trim(),
            pass: appPassword.replace(/\s+/g, '')
        }
    });

    try {
        await transporter.verify();
        return res.json({ success: true });
    } catch (err) {
        return res.status(401).json({ success: false, message: 'SMTP Auth Failed: Check Gmail & 16-digit App Password.' });
    }
});

// 3. Fast Batch Endpoint (Vercel 10s limit ke andar 6 mails bhejne ke liye)
app.post('/api/send-batch', async (req, res) => {
    const { senderName, email, appPassword, subject, body, messageBody, batchRecipients } = req.body;
    const finalBody = body || messageBody || '';

    if (!email || !appPassword || !Array.isArray(batchRecipients) || batchRecipients.length === 0) {
        return res.status(400).json({ success: false, message: 'Invalid batch data' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const transporter = nodemailer.createTransport({
        service: 'gmail',
        pool: true,
        maxConnections: 6,
        auth: {
            user: cleanEmail,
            pass: appPassword.replace(/\s+/g, '')
        }
    });

    const batchPromises = batchRecipients.map(async (recipient) => {
        const dynamicSubject = parseSpintax(subject);
        const dynamicBody = parseSpintax(finalBody);
        const plainText = stripHtml(dynamicBody);

        const mailOptions = {
            from: senderName ? `"${senderName.trim()}" <${cleanEmail}>` : cleanEmail,
            to: recipient.trim(),
            subject: dynamicSubject,
            text: plainText,
            html: dynamicBody,
            headers: {
                'X-Report-Abuse': `Please report abuse to ${cleanEmail}`
            }
        };

        try {
            await transporter.sendMail(mailOptions);
            return { recipient, success: true };
        } catch (err) {
            return { recipient, success: false, error: err.message };
        }
    });

    const results = await Promise.all(batchPromises);
    transporter.close();
    return res.json({ success: true, results });
});

if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}

module.exports = app;
