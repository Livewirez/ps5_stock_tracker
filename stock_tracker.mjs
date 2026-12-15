import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import dotenv from 'dotenv';

dotenv.config();

function parseArgs(argv) {
    const o = { wait: 3500, once: false, override: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--wait') o.wait = Number(argv[++i]);
        if (a === '--once') o.once = true; // single pass, handy for testing
        if (a === '--override') o.override = true; // single pass, handy for testing
    }
    return o;
}

const args = parseArgs(process.argv.slice(2));

// Official retailer product pages only.
const RETAILERS = {
    'PlayStation Direct': {
        url: 'https://direct.playstation.com/en-gb/buy-consoles/playstation5-pro-console-2-tb',
        maxPrice: 800.0,
    },
    'PlayStation Direct 2': {
        url: 'https://www.playstation.com/en-gb/ps5/ps5-pro/buy-now/',
        maxPrice: 800.0,
    },
    // 'PlayStation Direct PS5': {
    //     url: 'https://www.playstation.com/en-gb/ps5/1-tb-disc/product/two-dualsense-wireless-controllers-bundle/',
    //     maxPrice: 750.0,
    // },
    // AO: {
    //     url: 'https://ao.com/product/p5hehwsny02440-playstation-playstation5-pro-game-console-white-109447-291.aspx',
    //     maxPrice: 800.0,
    // },
    // Argos: {
    //     url: 'https://www.argos.co.uk/product/7797426/',
    //     maxPrice: 800.0,
    // },
    // Currys: {
    //     url: 'https://www.currys.co.uk/products/sony-playstation-5-pro-10272138.html',
    //     maxPrice: 800.0,
    // },
};


// npm install dotenv
/** ONE
 * require('dotenv').config();

  console.log(process.env.VALUE); 
*/
/**TWO
 import dotenv from 'dotenv';

dotenv.config();

console.log(process.env.VALUE);
 */
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const STATE_FILE = 'stock_state.json';
// const CHECK_INTERVAL = 2 * 60 * 1000; // 2 minutes
const CHECK_INTERVAL = 90 * 1000;

const UNAVAILABLE_PHRASES = [
    'currently out of stock',
    'currently unavailable',
    'out of stock',
    'temporarily unavailable',
    'not available for purchase',
    'back in stock soon',
    "this one flew off the shelves. but you haven't missed out, it's coming back!",
];

// Used only as a last-resort fallback.
const PURCHASE_PHRASES = ['add to basket', 'add to trolley', 'buy now', 'add to cart', 'sign in to order'];

// PlayStation CTA types that mean "you can order this".
const BUYABLE_CTA_TYPES = new Set(['ADD_TO_CART', 'PREORDER', 'PRE_ORDER']);

const timestamp = () => new Date().toLocaleTimeString('en-GB', { hour12: false });

/** Send a notification to your Telegram chat. */
async function notify(message) {
    if (!BOT_TOKEN || !CHAT_ID) {
        console.log('Telegram credentials are missing.');
        return;
    }
    
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: CHAT_ID,
                text: message,
                disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(15000),
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        } else {
            console.log(`HTTP ${response.status}: ${await response.text()}`)
        }
    } catch (err) {
        console.log(`Telegram notification failed: ${err.message}`);
    }
}

async function readState() {
    if (existsSync(STATE_FILE)) {
        try {
            return JSON.parse(await readFile(STATE_FILE, 'utf8'));
        } catch {
            // Corrupt or unreadable state file: start fresh.
        }
    }
    return {};
}

async function saveState(state) {
    await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * Extract a GBP price from visible text, ignoring finance figures
 * ("3 payments of £203.33", "Lease from £14.99/mo", "£18.95 p/m").
 * The console price is the largest remaining figure.
 */
function extractPrice(text) {
    const prices = [];

    for (const match of text.matchAll(/£\s*([\d,]+(?:\.\d{2})?)/g)) {
        const before = text.slice(Math.max(0, match.index - 25), match.index).toLowerCase();
        const after = text.slice(match.index + match[0].length, match.index + match[0].length + 6).toLowerCase();
        if (/payments? of|lease|from\s*$|save|over\s*$/.test(before)) continue;
        if (/^\s*(\/|p\/m|per|a month|pm)/.test(after)) continue;

        const price = parseFloat(match[1].replace(/,/g, ''));
        if (!Number.isNaN(price) && price >= 100 && price <= 3000) prices.push(price);
    }

    return prices.length ? Math.max(...prices) : null;
}

/**
 * PlayStation pages embed the product's real purchase state as JSON in
 * <script id="env:..." type="application/json">. Read it from there instead of
 * guessing from page text (which contains "out of stock" in FAQ/marketing copy
 * and Klarna/lease prices).
 *
 * Returns null if the page has no such data, otherwise
 * { buyable, types: [...], price, label, name }.
 */
async function readPlayStationCtas(page) {
    const blobs = await page
        .$$eval('script[type="application/json"][id^="env:"]', (els) => els.map((e) => e.textContent))
        .catch(() => []);

    const ctas = [];
    let name = null;

    for (const blob of blobs) {
        let data;
        try { data = JSON.parse(blob); } catch { continue; }

        const cache = data?.cache;
        const root = cache?.ROOT_QUERY;
        if (!cache || !root) continue;

        const productKey = Object.keys(root).find((k) => k.startsWith('productRetrieve'));
        const product = productKey ? cache[root[productKey]?.__ref] : null;
        if (!product) continue;

        name ??= product.name;

        const refs = (product.webctas ?? []).map((r) => r.__ref);
        if (product.activeCtaId) refs.push(`GameCTA:${product.activeCtaId}`);

        for (const ref of new Set(refs)) {
            const cta = cache[ref];
            if (!cta) continue;
            const rawLabel = cta.local?.ctaLabel;
            ctas.push({
                type: cta.type ?? cta.action?.type ?? 'UNKNOWN',
                label: data.translations?.[rawLabel] ?? rawLabel ?? '',
                price: typeof cta.price?.discountedValue === 'number'
                    ? cta.price.discountedValue / 100
                    : null,
            });
        }

        // A product with no CTAs at all is the usual "not available" state.
        if (!refs.length) ctas.push({ type: 'NONE', label: '', price: null });
    }

    if (!ctas.length) return null;

    const buy = ctas.find((c) => BUYABLE_CTA_TYPES.has(c.type));
    const priced = buy ?? ctas.find((c) => c.price !== null);
    return {
        buyable: Boolean(buy),
        types: [...new Set(ctas.map((c) => c.type))],
        label: (buy ?? ctas[0]).label,
        price: priced?.price ?? null,
        name,
    };
}

/** Visible, enabled PlayStation purchase button (fallback if JSON is missing). */
async function hasPurchaseButton(page) {
    const btn = page.locator('[data-qa="mfeCtaMain#cta#action"]').first();
    try {
        if (!(await btn.count())) return false;
        if (!(await btn.isVisible()) || !(await btn.isEnabled())) return false;
        const label = (await btn.innerText()).toLowerCase();
        return PURCHASE_PHRASES.some((p) => label.includes(p));
    } catch {
        return false;
    }
}

/**
 * Return a stock signal:
 *   in_stock          - retailer's own data says it can be ordered
 *   possible_stock    - text-based guess only
 *   unavailable / over_price_limit / unknown / check_failed
 */
async function inspectPage(page, name, config) {
    try {
        await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(args.wait); // let client-side content render

        const text = await page.locator('body').innerText({ timeout: 15000 });
        const textLower = text.toLowerCase();
        console.log(`[${timestamp()}] ${name}: page loaded`);

        // 1. Structured data (PlayStation pages).
        const ps = await readPlayStationCtas(page);
        if (ps) {
            const price = ps.price ?? extractPrice(text);
            const detail = `cta=${ps.types.join('|')}${ps.label ? ` "${ps.label}"` : ''}`;
            if (!ps.buyable) return { status: 'unavailable', price, detail };
            if (price !== null && price > config.maxPrice) return { status: 'over_price_limit', price, detail };
            return { status: 'in_stock', price, detail };
        }

        // 2. Real purchase button in the DOM.
        if (await hasPurchaseButton(page)) {
            const price = extractPrice(text);
            if (price !== null && price > config.maxPrice) return { status: 'over_price_limit', price, detail: 'button' };
            return { status: 'in_stock', price, detail: 'button' };
        }

        // 3. Text heuristics (other retailers).
        const price = extractPrice(text);
        if (UNAVAILABLE_PHRASES.some((p) => textLower.includes(p))) {
            return { status: 'unavailable', price, detail: 'text' };
        }
        if (price !== null && price > config.maxPrice) {
            return { status: 'over_price_limit', price, detail: 'text' };
        }
        if (PURCHASE_PHRASES.some((p) => textLower.includes(p))) {
            return { status: 'possible_stock', price, detail: 'text' };
        }
        return { status: 'unknown', price, detail: 'text' };
    } catch (err) {
        console.log(`${name}: could not check page: ${err.message}`);
        return { status: 'check_failed', price: null, detail: '' };
    }
}

async function main() {
    const state = await readState();

    console.log('PS5 stock tracker started.');
    console.log(`Monitoring: ${Object.keys(RETAILERS).join(', ')}`);

    const browser = await chromium.launch({ headless: true });

    let stopping = false;
    const shutdown = async () => {
        if (stopping) return;
        stopping = true;
        console.log('Tracker stopped.');
        await browser.close().catch(() => {});
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    try {
        const context = await browser.newContext({
            locale: 'en-GB',
            timezoneId: 'Europe/London',
        });
        const page = await context.newPage();

        while (!stopping) {
            for (const [name, config] of Object.entries(RETAILERS)) {
                const { status, price, detail } = await inspectPage(page, name, config);
                const previous = state[name] ?? 'unknown';

                console.log(`  ${name}: ${status}; price=${price}; ${detail}; previous=${previous}`);

                const isStock = status === 'in_stock' || status === 'possible_stock';
                const wasStock = previous === 'in_stock' || previous === 'possible_stock';

                if (args.override && isStock) {
                    console.log(` Handling Override Trigger for ${name}: ${status}; price=${price};`);

                    const priceText = price !== null ? `£${price.toFixed(2)}` : 'Price not detected';
                    const headline = status === 'in_stock'
                        ? '🎮 IN STOCK - ADD TO CART IS LIVE!'
                        : '🎮 POSSIBLE RESTOCK (unconfirmed)';

                    await notify(
                        `${headline}\n\n` +
                        `Retailer: ${name}\n` +
                        `Price: ${priceText}\n\n` +
                        `${config.url}\n\n` +
                        `Stock is not confirmed until the retailer's checkout accepts your order.`
                    );
                }

                if (isStock && !wasStock) {
                    const priceText = price !== null ? `£${price.toFixed(2)}` : 'Price not detected';
                    const headline = status === 'in_stock'
                        ? '🎮 IN STOCK - ADD TO CART IS LIVE!'
                        : '🎮 POSSIBLE RESTOCK (unconfirmed)';

                    await notify(
                        `${headline}\n\n` +
                        `Retailer: ${name}\n` +
                        `Price: ${priceText}\n\n` +
                        `${config.url}\n\n` +
                        `Stock is not confirmed until the retailer's checkout accepts your order.`
                    );
                }

                // Do not overwrite a previous status after a failed page load.
                if (status !== 'check_failed') state[name] = status;
                await saveState(state);

                await sleep(3500); // spacing between retailers
            }

            if (args.once) break;
            await sleep(CHECK_INTERVAL);
        }
    } finally {
        if (!stopping) await browser.close().catch(() => {});
    }
}

await main();
