import express from 'express'
import ingestionRoutes from './ingestionRoutes.js'
import copilotRoutes from './copilotRoutes.js'
import dashboardRoutes from './dashboardRoutes.js'
import trendMarketRoutes from './trendMarketRoutes.js'
import analyticsRoutes from './analyticsRoutes.js'
import kpiPacksRoutes from './kpiPacksRoutes.js'
import glossaryRoutes from './glossaryRoutes.js'
import explorerRoutes from './explorerRoutes.js'
import semanticRoutes from './semanticRoutes.js'
import intelligenceRoutes from './intelligenceRoutes.js'

const router = express.Router()

router.use('/', ingestionRoutes)
router.use('/', copilotRoutes)
router.use('/', dashboardRoutes)
router.use('/', trendMarketRoutes)
router.use('/', analyticsRoutes)
router.use('/', kpiPacksRoutes)
router.use('/', glossaryRoutes)
router.use('/', explorerRoutes)
router.use('/', semanticRoutes)
router.use('/', intelligenceRoutes)

export default router
