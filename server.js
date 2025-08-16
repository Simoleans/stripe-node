// server.js
import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import Stripe from 'stripe'

const app = express()
const port = process.env.PORT || 3001
const stripe = new Stripe(process.env.STRIPE_SECRET, { apiVersion: '2024-06-20' })

// CORS
const corsOrigin = process.env.CORS_ORIGIN || '*'
app.use(cors({ origin: corsOrigin }))

// OJO: el webhook necesita raw body; lo configuramos después
app.use((req, res, next) => {
  if (req.originalUrl.startsWith('/api/stripe/webhook')) {
    next()
  } else {
    express.json()(req, res, next)
  }
})

/**
 * Mapeo seguro: productId (slug del front) -> price_id LIVE
 * Ajusta estos valores con tus prices reales
 */
const PRODUCT_TO_PRICE = {
  'elite-max-mensual': 'price_1RnTxELWLmj781TYrxkkf3RA',
  'elite-max-anual':   'price_XXXXXXXX_anual',
  'elite-prueba':      'price_XXXXXXXX_prueba',
  'standar-plus':      'price_XXXXXXXX_standar_plus',
  'elite-plus-mxn':    'price_XXXXXXXX_elite_plus_mxn',
  'standar-mxn':       'price_XXXXXXXX_standar_mxn',
  'medical-beauty':    'price_XXXXXXXX_medical_beauty'
}

// (Opcional) lista blanca rápida
const ALLOWED_PRICES = new Set(Object.values(PRODUCT_TO_PRICE))

/**
 * POST /api/stripe/checkout
 * Body: { productId?: string, priceId?: string, quantity?, metadata?, utm? }
 */
app.post('/api/stripe/checkout', async (req, res) => {
  try {
    const { productId, priceId, quantity = 1, metadata = {}, utm = {} } = req.body || {}

    const resolvedPriceId = priceId || PRODUCT_TO_PRICE[productId]
    if (!resolvedPriceId || !ALLOWED_PRICES.has(resolvedPriceId)) {
      return res.status(400).json({ error: 'Invalid priceId/productId' })
    }

    // Detectar si el price es recurrente o one-time
    const price = await stripe.prices.retrieve(resolvedPriceId)
    const mode = price.recurring ? 'subscription' : 'payment'

    const session = await stripe.checkout.sessions.create({
      mode,
      line_items: [{ price: resolvedPriceId, quantity: Math.max(1, Number(quantity) || 1) }],
      success_url: 'https://tu-dominio.com/?sid={CHECKOUT_SESSION_ID}',
      cancel_url:  'https://tu-dominio.com/cancel', // o tu página que quieras
      client_reference_id: utm.fbclid || undefined,
      metadata: { ...metadata, ...utm },
      // Opcionales:
      // allow_promotion_codes: true,
      // automatic_tax: { enabled: true },
      // customer_email: 'opcional@correo.com',
    })

    // Puedes devolver JSON (front hará window.location = url)
    res.json({ url: session.url })
    // O redirigir aquí con: res.redirect(303, session.url)
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Checkout creation failed' })
  }
})

/**
 * GET /api/stripe/session?sid=cs_test_...
 * Verifica estado en success page (para disparar pixel)
 */
app.get('/api/stripe/session', async (req, res) => {
  try {
    const { sid } = req.query
    if (!sid) return res.status(400).json({ error: 'Missing sid' })

    // expand para obtener line_items y price si lo necesitas
    const session = await stripe.checkout.sessions.retrieve(sid, {
      expand: ['line_items.data.price']
    })

    res.json({
      id: session.id,
      paid: session.payment_status === 'paid',
      amount_total: session.amount_total,
      currency: session.currency,
      mode: session.mode,
      price_ids: session.line_items?.data?.map(li => li.price?.id),
      metadata: session.metadata,
      client_reference_id: session.client_reference_id
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Session retrieve failed' })
  }
})

/**
 * POST /api/stripe/webhook
 * Configura endpoint en Stripe Dashboard y coloca STRIPE_WEBHOOK_SECRET en .env
 * Este endpoint debe recibir el body en bruto (raw)
 */
import bodyParser from 'body-parser'
app.post(
  '/api/stripe/webhook',
  bodyParser.raw({ type: 'application/json' }),
  (req, res) => {
    const sig = req.headers['stripe-signature']
    let event

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET
      )
    } catch (err) {
      console.error('⚠️  Webhook signature verification failed.', err.message)
      return res.status(400).send(`Webhook Error: ${err.message}`)
    }

    // Maneja eventos necesarios
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object
        // TODO: guarda en BD, envía email, etc.
        console.log('✅ checkout.session.completed', session.id)
        break
      }
      case 'invoice.payment_failed': {
        console.log('❌ invoice.payment_failed')
        break
      }
      default:
        // otros eventos según tus necesidades
        break
    }

    res.json({ received: true })
  }
)

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`)
})
