import 'dotenv/config';
import express from 'express';
import nodemailer from 'nodemailer';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const SITE_PASSWORD = String(process.env.SITE_PASSWORD || '').trim();

const globalSession = { stopRequested: false };
const poolMap = new Map();

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const randomInt = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

const generateUniqueRef = () =>
  crypto.randomBytes(3).toString('hex').toUpperCase();

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

/* ==========================================================================
1. DIRECT GMAIL SMTP TRANSPORTER
   ========================================================================== */
function closeAllPools() {
  for (const [key, transporter] of poolMap.entries()) {
    try {
      transporter.close();
    } catch {
      // Ignore close errors
    }
    poolMap.delete(key);
  }
}

function getNativeTransporter(email, appPassword) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  const cleanPass = String(appPassword || '').replace(/\s+/g, '').trim();
  const senderDomain = cleanEmail.includes('@')
    ? cleanEmail.split('@')[1]
    : 'gmail.com';
  const key = `native_${cleanEmail}_${cleanPass}`;

  for (const [existingKey, existingTransporter] of poolMap.entries()) {
    if (existingKey !== key) {
      try {
        existingTransporter.close();
      } catch {
        // Ignore
      }
      poolMap.delete(existingKey);
    }
  }

  if (!poolMap.has(key)) {
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      name: senderDomain,
      auth: {
        user: cleanEmail,
        pass: cleanPass,
      },
      pool: true,
      maxConnections: 2,
      maxMessages: 60,
      socketTimeout: 30000,
      connectionTimeout: 30000,
      tls: {
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
      },
    });
    poolMap.set(key, transporter);
  }

  return poolMap.get(key);
}

/* ==========================================================================
2. RECIPIENT DATA, VARIATION & SPINTAX ENGINE
   ========================================================================== */
function isValidEmailAddress(email) {
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(
    String(email || '').trim()
  );
}

function parseRecipientData(input) {
  let email = '';
  let rawName = '';

  if (typeof input === 'object' && input !== null) {
    email = String(input.email || input.recipient || '').trim();
    rawName = String(
      input.name || input.fullName || input.first_name || ''
    ).trim();
  } else if (typeof input === 'string') {
    const str = input.trim();
    const angleMatch = str.match(/^(?:"?([^"]*)"?\s)?<([^>]+)>$/);
    if (angleMatch) {
      rawName = angleMatch[1] ? angleMatch[1].trim() : '';
      email = angleMatch[2].trim();
    } else if (str.includes(',')) {
      const parts = str.split(',');
      if (parts[0].includes('@')) {
        email = parts[0].trim();
        rawName = (parts[1] || '').trim();
      } else {
        rawName = (parts[0] || '').trim();
        email = (parts[1] || '').trim();
      }
    } else {
      email = str;
    }
  }

  email = email.toLowerCase().trim();
  if (!isValidEmailAddress(email)) {
    return null;
  }

  if (!rawName && email.includes('@')) {
    const prefix = email.split('@')[0];
    rawName = prefix.replace(/[0-9_.-]+/g, ' ').trim();
  }

  const formattedName = rawName
    ? rawName
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ')
    : '';

  const firstName = formattedName ? formattedName.split(' ')[0] : '';
  const domain = email.includes('@') ? email.split('@')[1] : '';

  return {
    email,
    name: formattedName,
    firstName,
    domain,
  };
}

function parseSpintax(text) {
  if (!text) return '';
  let spun = String(text);
  const regex = /\{([^{}]+)\}/;
  let iterations = 0;

  while (regex.test(spun) && iterations < 50) {
    spun = spun.replace(regex, (_, choices) => {
      if (!choices.includes('|')) return choices.trim();
      const options = choices.split('|');
      const pick = options[randomInt(0, options.length - 1)];
      return pick !== undefined ? pick.trim() : '';
    });
    iterations++;
  }

  return spun.replace(/[{}]/g, '').replace(/[ \t]{2,}/g, ' ').trim();
}

function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function extractTemplateDeck(rawTemplate) {
  if (!rawTemplate) return [''];
  const cleanRaw = String(rawTemplate).trim();
  const isHtml = /<[a-z][\s\S]*>/i.test(cleanRaw);

  if (!isHtml) {
    const lines = cleanRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const looksLikeVariationList =
      lines.length >= 2 &&
      lines.filter((l) =>
        /^(hi|hello|hey|your|good|quick|just|checking|saw)\b/i.test(l)
      ).length >= Math.ceil(lines.length * 0.5);

    if (looksLikeVariationList) {
      return shuffleArray(lines);
    }
  }

  return [cleanRaw];
}

function personalizeContent(template, recipient, uniqueTag = '') {
  if (!template) return '';
  let content = parseSpintax(template);

  const displayName = recipient.name || recipient.firstName || 'there';
  const displayFirstName = recipient.firstName || displayName;

  content = content
    .replace(/\{Name\}|\{\{name\}\}/gi, displayName)
    .replace(/\{FirstName\}|\{\{first_name\}\}|\{\{firstname\}\}/gi, displayFirstName)
    .replace(/\{First_Name\}/gi, displayFirstName)
    .replace(/\{Email\}|\{\{email\}\}/gi, recipient.email)
    .replace(/\{Domain\}|\{\{domain\}\}/gi, recipient.domain)
    .replace(/\{Ref\}|\{\{ref_code\}\}/gi, uniqueTag);

  return content.trim();
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildPlainAndHtml(personalizedBody, isHtml, uniqueTag) {
  const cleanText = String(personalizedBody || '').trim();
  const textWithRef = uniqueTag ? `${cleanText}\n\nRef: ${uniqueTag}` : cleanText;

  if (isHtml) {
    const plainFallback = cleanText
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p\s*>/gi, '\n\n')
      .replace(/<\/div\s*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const htmlBody = uniqueTag
      ? `${cleanText}<p style="margin-top:16px;color:#555555;font-size:12px;">Ref: ${escapeHtml(uniqueTag)}</p>`
      : cleanText;

    return {
      text: uniqueTag ? `${plainFallback}\n\nRef: ${uniqueTag}` : plainFallback,
      html: `<div dir="ltr" style="font-family: Arial, sans-serif; font-size: 14px; color: #222222; line-height: 1.55;">${htmlBody}</div>`,
    };
  }

  const safeHtmlParagraphs = textWithRef
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 12px 0;">${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('');

  return {
    text: textWithRef,
    html: `<div dir="ltr" style="font-family: Arial, sans-serif; font-size: 14px; color: #222222; line-height: 1.55;">${safeHtmlParagraphs}</div>`,
  };
}

function safeSseWrite(res, payload) {
  if (res.writableEnded || res.closed) return;
  try {
    res.write(payload);
  } catch {
    // Ignore write error if client disconnected
  }
}

/* ==========================================================================
3. API ROUTES
   ========================================================================== */
app.post('/api/auth', (req, res) => {
  if (!SITE_PASSWORD) {
    return res
      .status(500)
      .json({ success: false, message: 'SITE_PASSWORD is not configured on server' });
  }

  const { password } = req.body || {};
  if (typeof password === 'string' && password === SITE_PASSWORD) {
    return res.json({ success: true, message: 'Authorized' });
  }

  return res.status(401).json({ success: false, message: 'Unauthorized Password' });
});

app.post('/api/verify', async (req, res) => {
  const { email, appPassword } = req.body || {};

  if (!email || !appPassword) {
    return res.status(400).json({ success: false, message: 'Credentials required' });
  }

  const cleanPass = String(appPassword).replace(/\s+/g, '').trim();
  if (cleanPass.length !== 16) {
    return res
      .status(400)
      .json({ success: false, message: 'App Password must be 16 characters' });
  }

  try {
    const transporter = getNativeTransporter(email, appPassword);
    await transporter.verify();
    return res.json({ success: true, message: 'SMTP ready' });
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: err?.message || 'SMTP Auth Failed. Check 16-char App Password.',
    });
  }
});

/* ==========================================================================
4. STREAMING ROUTE (MANAGED SPEED + UNIQUE VARIATION PER EMAIL)
   ========================================================================== */
app.post('/api/send-stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  const { email, appPassword, senderName, subject, messageBody, recipients } =
    req.body || {};

  if (!email || !appPassword || !Array.isArray(recipients) || recipients.length === 0) {
    safeSseWrite(
      res,
      `data: ${JSON.stringify({ success: false, error: 'Invalid Request Data' })}\n\n`
    );
    safeSseWrite(res, 'data: [DONE]\n\n');
    return res.end();
  }

  const cleanEmail = String(email).toLowerCase().trim();
  const cleanSenderName = String(senderName || '').replace(/["\r\n]/g, '').trim();
  const senderDomain = cleanEmail.includes('@')
    ? cleanEmail.split('@')[1]
    : 'gmail.com';
  globalSession.stopRequested = false;

  const keepAlivePing = setInterval(() => {
    safeSseWrite(res, ': keep-alive\n\n');
  }, 4000);

  const defaultSubject = '{Quick question|Site overview|Quick note|Checking in}';
  const defaultBody =
    '{Hi|Hello|Hey} {FirstName}, {I took a quick look at|I noticed something on} {Domain} {and wanted to share a quick note|that may be worth a quick check}.';

  const finalSubjectTemplate =
    subject && String(subject).trim() ? String(subject).trim() : defaultSubject;
  const rawBodyTemplate =
    messageBody && String(messageBody).trim()
      ? String(messageBody).trim()
      : defaultBody;

  let templateDeck = extractTemplateDeck(rawBodyTemplate);
  let deckIndex = 0;
  let lastUsedTemplate = '';

  const transporter = getNativeTransporter(email, appPassword);
  const BATCH_SIZE = 2;

  try {
    for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
      if (globalSession.stopRequested || res.closed) {
        safeSseWrite(
          res,
          `data: ${JSON.stringify({ success: false, error: 'Stopped by User' })}\n\n`
        );
        break;
      }

      const currentBatch = recipients.slice(i, i + BATCH_SIZE);

      const batchTasks = currentBatch.map(async (rawRecipient, idx) => {
        if (globalSession.stopRequested || res.closed) return;

        const recipient = parseRecipientData(rawRecipient);
        if (!recipient) {
          safeSseWrite(
            res,
            `data: ${JSON.stringify({
              success: false,
              recipient: String(rawRecipient || ''),
              error: 'Invalid email address',
            })}\n\n`
          );
          return;
        }

        if (deckIndex >= templateDeck.length) {
          templateDeck = shuffleArray(templateDeck);
          deckIndex = 0;
        }

        let selectedTemplate = templateDeck[deckIndex++];
        if (templateDeck.length > 1 && selectedTemplate === lastUsedTemplate) {
          selectedTemplate = templateDeck[deckIndex % templateDeck.length];
        }
        lastUsedTemplate = selectedTemplate;

        const uniqueTag = generateUniqueRef();

        try {
          if (idx > 0) {
            await delay(randomInt(450, 900));
          }

          const personalizedSubject = personalizeContent(
            finalSubjectTemplate,
            recipient,
            uniqueTag
          );
          const personalizedBody = personalizeContent(
            selectedTemplate,
            recipient,
            uniqueTag
          );
          const isHtml = /<[a-z][\s\S]*>/i.test(personalizedBody);
          const { text, html: htmlContent } = buildPlainAndHtml(
            personalizedBody,
            isHtml,
            uniqueTag
          );

          const mailOptions = {
            from: cleanSenderName
              ? `"${cleanSenderName}" <${cleanEmail}>`
              : cleanEmail,
            to: recipient.name
              ? `"${recipient.name}" <${recipient.email}>`
              : recipient.email,
            replyTo: cleanEmail,
            subject: personalizedSubject,
            text,
            html: htmlContent,
            headers: {
              'Message-ID': `<${Date.now()}.${uniqueTag}.${randomInt(1000, 9999)}@${senderDomain}>`,
            },
          };

          await transporter.sendMail(mailOptions);

          safeSseWrite(
            res,
            `data: ${JSON.stringify({
              success: true,
              recipient: recipient.email,
              name: recipient.name,
              ref: uniqueTag,
            })}\n\n`
          );
        } catch (err) {
          safeSseWrite(
            res,
            `data: ${JSON.stringify({
              success: false,
              recipient: recipient.email,
              error: err?.message || 'SMTP send failed',
            })}\n\n`
          );
        }
      });

      await Promise.allSettled(batchTasks);

      if (
        i + BATCH_SIZE < recipients.length &&
        !globalSession.stopRequested &&
        !res.closed
      ) {
        await delay(randomInt(2000, 3800));
      }
    }
  } finally {
    clearInterval(keepAlivePing);
    closeAllPools();
    safeSseWrite(res, 'data: [DONE]\n\n');
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.post('/api/stop', (req, res) => {
  globalSession.stopRequested = true;
  closeAllPools();
  res.json({ success: true, message: 'Stopped by User' });
});

app.use((req, res) => {
  const filePath = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(filePath)) {
    return res.sendFile(filePath);
  }
  return res.status(200).send('OK');
});

if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Mailer server running on port ${PORT}`);
  });
}

export default app;
