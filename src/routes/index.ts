import express, { Request, Response } from 'express';
import GetRumorsService from '../../../services/rumors/GetRumorsService';

const router = express.Router();

/**
 * Get rumors with pagination and optional symbol filtering
 * Success Response
 * request: curl -X GET "http://localhost:3000/web/trade/rumors?page=1&symbol=ETH"
 * response: {"success":true,"data":{"rumors":[...],"pagination":{...}}}
 *
 * Error Response
 * request: curl -X GET http://localhost:3000/web/trade/rumors
 * response: {"success":false,"data":{"msg":""}}
 */
router.get('/rumors',
    async (req: Request, res: Response) => {
        req.internalDecodedParams.apiName = APIName.getRumors;
        const requestQuery = req.query as any;
        Object.assign(requestQuery, { internalDecodedParams: req.internalDecodedParams });
        const serviceResponse: any = await new GetRumorsService(requestQuery).perform();
        Logger.debug(`routes::web::trade::rumors::serviceResponse: ${JSON.stringify(serviceResponse)}`);
        return ResponseHelper.renderWithStatus(serviceResponse, res);
    }
);

export default router;
