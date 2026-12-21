import type { Adjustment, BacktestResult, CustomStrategySpec, Interval, Strategy, Trade } from '../types'
import type { AIStage, ComputeContext, MarketInput } from './model'
import { checkCancelled } from './model'
import { calculateIndicators } from './indicators'
import { calculateMetrics, drawdownSeries, regimeMetrics } from './metrics'
import { buildEvaluation } from './evaluation'
import { contributionSchedule, generateCustomTarget, generateTargetExposure, getStrategy, validateParams } from './strategies'
import { generatePythonTargets } from './pythonProgram'
import type { PythonInstruction } from './pythonProgram'
import { dailyActionLedger, researchBars } from './dailyActions'
import { LONG_BACKTEST_BARS, REPORT_POINTS, REPORT_TRADES, unpackTargets } from './longBacktest'
import type { PortablePlan } from './portablePython'
interface Pipeline {max_position:number;commission_rate:number;slippage_rate:number;max_participation_rate:number;ai_stages?:AIStage[]}
const closeEnough=(a:number,b:number,atol:number)=>Math.abs(a-b)<=atol+1e-5*Math.abs(b)
function requestNumber(request:Record<string,unknown>,key:string,fallback:number,min:number,max=Infinity,inclusiveMin=true,inclusiveMax=true):number{
 const raw=request[key]??fallback
 if(typeof raw==='boolean'||(typeof raw!=='number'&&typeof raw!=='string'))throw new Error(`${key} 必须为数字`)
 const n=Number(raw);if(!Number.isFinite(n)||(inclusiveMin?n<min:n<=min)||(inclusiveMax?n>max:n>=max))throw new Error(`${key} 超出有效范围`);return n
}
export async function runBacktest(request:Record<string,unknown>,market:MarketInput,context?:ComputeContext):Promise<BacktestResult>{
 checkCancelled(context)
 const executionModel=request.execution_model??'native'
 if(!['native','unified'].includes(String(executionModel)))throw new Error('不支持的成交口径')
 const publishedAutoDaily = request.data_source === 'auto' && market.source === 'rqalpha-sina'
  && market.adjustment === 'raw' && market.interval === '1d'
  && market.asset.asset_class === 'equity' && /\.(SS|SZ)$/i.test(market.asset.symbol)
 if(executionModel==='unified'&&((market.source!=='hf-ohlcv'&&!publishedAutoDaily)||request.release_id)) {
  throw new Error('统一研究口径需要已发布的不复权 A 股行情与已解析的策略')
 }
 if(market.source==='baostock-disputed'||market.source==='hf-unverified')throw new Error('该长历史数据来源或 OHLCV 尚未核验，仅供查看，不能用于回测')
 const bars=market.bars;if(bars.length<40)throw new Error('至少需要40根K线才能回测')
 for(let i=0;i<bars.length;i++){const b=bars[i];if(![b.time,b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)||b.open<=0||b.close<=0||b.high<=0||b.low<=0||b.volume<0||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)||(i>0&&b.time<=bars[i-1].time))throw new Error('行情存在缺失、非有限值、无效价格或重复/乱序时间，不能回测')}
 const interval=String(request.interval??market.interval??'1d') as Interval
 if(!['1m','5m','15m','1h','4h','1d','1wk'].includes(interval))throw new Error('不支持的K线周期')
 const adjustment=String(market.adjustment??request.adjustment??'auto') as Adjustment
 if(!['auto','raw','forward','backward'].includes(adjustment))throw new Error('不支持的复权方式')
 const initial=requestNumber(request,'initial_capital',100000,0,Infinity,false),spread=requestNumber(request,'spread_rate',.0005,0,.1)
 let maxPosition=requestNumber(request,'max_position',.95,0,1,false),commission=requestNumber(request,'commission_rate',.001,0,.1),slippage=requestNumber(request,'slippage_rate',.0005,0,.1),participation=requestNumber(request,'max_participation_rate',.01,0,1,false)
 const stop=request.stop_loss==null?null:requestNumber(request,'stop_loss',0,0,1,false,false),take=request.take_profit==null?null:requestNumber(request,'take_profit',0,0,Infinity,false)
 const pipeline=request.execution_pipeline as Pipeline|null|undefined
 let stages:AIStage[]=[]
 if(pipeline){maxPosition=Math.min(maxPosition,requestNumber(pipeline as unknown as Record<string,unknown>,'max_position',.5,0,1,false));commission=requestNumber(pipeline as unknown as Record<string,unknown>,'commission_rate',.001,0,.1);slippage=requestNumber(pipeline as unknown as Record<string,unknown>,'slippage_rate',.0005,0,.1);participation=requestNumber(pipeline as unknown as Record<string,unknown>,'max_participation_rate',.01,0,1,false);stages=(pipeline.ai_stages??[]).filter(s=>s.enabled);if(new Set(stages.map(s=>s.stage)).size!==stages.length)throw new Error('AI 阶段不能重复');if(stages.length&&!context?.aiReview)throw new Error('浏览器历史 AI 回测需要配置审核回调；本次计算未启动')}
 const strategyId=String(request.strategy_id??'sma_cross'),custom=request.custom_strategy as CustomStrategySpec|null|undefined,program=request.python_program as PythonInstruction[]|undefined,python=request.python_source!=null||program!=null
 if(request.python_source!=null&&!program)throw new Error('受限 Python 源码需先编译为已验证整数指令')
 if(python&&(custom||Object.keys((request.params??{}) as object).length||strategyId!=='python_bounded'))throw new Error('受限Python回测不接受其他策略或参数')
 const portable=strategyId==='python_portable',plan=request.portable_plan as PortablePlan|undefined
 const portableTargets = portable && plan?.targets_gzip ? await unpackTargets(plan.targets_gzip, bars.length) : plan?.targets
 if(portable&&(!plan||!portableTargets||portableTargets.length!==bars.length||plan.start!==bars[0].time||plan.end!==bars.at(-1)!.time||portableTargets.some(v=>!Number.isFinite(v)||v<0||v>1)))throw new Error('Python仓位计划与行情区间不一致')
 let strategy:Strategy
 if(portable)strategy={id:'python_portable',name:plan!.name,category:'代码',description:'隔离Python自定义仓位策略',suitable_for:'自定义研究',risk_level:'高',mode:'single',parameters:[]}
 else if(python)strategy={id:'python_bounded',name:'受限Python策略',category:'代码',description:'整数Python子集；本次回测不生成ZKP',suitable_for:'收盘价格与均线条件',risk_level:'高',mode:'single',parameters:[]}
 else if(custom)strategy={id:custom.id,name:custom.name,category:'自定义',description:custom.description,suitable_for:'由用户定义的条件组合',risk_level:'高',mode:'single',parameters:[]}
 else strategy=getStrategy(strategyId)
 if(strategy.mode!=='single')throw new Error('组合策略请使用组合回测接口')
 const scheduled=strategyId==='scheduled_dca'&&!custom,scheduleParams=scheduled?validateParams(strategyId,(request.params??{}) as Record<string,unknown>):{},due=scheduled?contributionSchedule(bars.map(b=>b.time),Number(scheduleParams.every),String(scheduleParams.unit),Number(scheduleParams.start_delay)):[]
 const {target,reasons}=portable?{target:portableTargets!,reasons:null}:python?generatePythonTargets(bars,program!,maxPosition):scheduled?{target:bars.map(()=>0),reasons:bars.map(()=>'固定金额定投')}:custom?generateCustomTarget(bars,custom,maxPosition):generateTargetExposure(bars,strategyId,(request.params??{}) as Record<string,unknown>,maxPosition)
 const portableReason = portable ? `${plan!.name} · Python收盘信号` : ''
 context?.progress?.(.05,'策略信号已计算')
 const actionData = executionModel === 'native' && request.daily_action_version === market.dailyActions?.version ? market.dailyActions : undefined
 const applyActions = actionData && dailyActionLedger(actionData)
 let cash=initial,quantity=0,averageCost=0,receivables=0,pendingTarget=0,pendingReason='初始状态',lastSignalTarget=0,activeTarget=0,rebalancing=false,aiReviews=0
 const trades:Trade[]=[],equityValues:number[]=[],exposures:number[]=[],aiStarted=performance.now(),benchmarkUnits=initial/bars[0].close
 for(let i=0;i<bars.length;i++){
  checkCancelled(context)
  const b=bars[i],open=b.open
  const previousCost = averageCost
  if (applyActions) {
   const adjusted = applyActions(b.time, quantity, averageCost)
   quantity = adjusted.quantity
   averageCost = adjusted.cost
   cash += adjusted.paid
   receivables = adjusted.outstanding
  }
  const preEquity=cash+receivables+quantity*open
  if(i>0){
   if(!closeEnough(pendingTarget,lastSignalTarget,1e-9)){lastSignalTarget=pendingTarget;activeTarget=pendingTarget;rebalancing=true}
   const currentFraction=preEquity>0?quantity*open/preEquity:0;let desiredQuantity=open>0?activeTarget*preEquity/open:quantity
   if(scheduled){rebalancing=due[i-1];const impact=1+slippage+spread/2,budget=Math.min(Number(scheduleParams.amount),Math.max(0,cash)),allowed=Math.max(0,maxPosition*preEquity-quantity*open),addition=rebalancing?Math.min(budget/(open*impact*(1+commission)),allowed/(open*impact)):0;desiredQuantity=quantity+addition;activeTarget=preEquity>0?desiredQuantity*open/preEquity:0;pendingReason='固定金额定投（下一根开盘）'}
   if(quantity>0&&previousCost>0){const previousClose=bars[i-1].close;if(stop&&previousClose<=previousCost*(1-stop)){activeTarget=0;rebalancing=true;desiredQuantity=0;pendingReason='收盘确认止损'}else if(take&&previousClose>=previousCost*(1+take)){activeTarget=0;rebalancing=true;desiredQuantity=0;pendingReason='收盘确认止盈'}}
   let delta=desiredQuantity-quantity
   const minChange=scheduled?.01:Math.max(preEquity*.001,1)
   if(context?.aiReview&&rebalancing&&Math.abs(delta*open)>=minChange){const forced=pendingReason==='收盘确认止损'||pendingReason==='收盘确认止盈'||(delta<0&&currentFraction>maxPosition);let scale=1
    for(const stage of stages){if(forced||(['entry','buy_size'].includes(stage.stage)&&delta<=0)||(stage.stage==='sell_size'&&delta>=0))continue;aiReviews++;if(performance.now()-aiStarted>75000)throw new Error('AI 审核超过本次回测时间预算；请缩短回测范围或减少启用阶段');if(aiReviews>200)throw new Error('本次 AI 回测超过 200 次审核；请缩短时间范围或减少 AI 阶段')
     const review=await context.aiReview({stage:stage.stage,side:delta>0?'buy':'sell',closed_bars:bars.slice(Math.max(0,i-20),i),signal:pendingReason,scale,authority:stage.authority,instructions:stage.instructions,timeout_ms:stage.timeout_ms});checkCancelled(context);if(review.status!=='inference_completed'||!Number.isFinite(review.scale))throw new Error(`AI 阶段 ${stage.stage} 调用失败，本次回测中止，请检查模型配置与连接`);let reviewed=review.scale;if(stage.authority==='reduce_only')reviewed=Math.max(reviewed,scale*(1-stage.max_reduction));scale=Math.min(scale,Math.max(0,reviewed))
    }delta*=scale
   }
   if(rebalancing&&Math.abs(delta*open)>=minChange&&(scheduled||Math.abs(currentFraction-activeTarget)>=.001)){
    const side=delta>0?'buy':'sell',impact=slippage+spread/2,executionPrice=open*(side==='buy'?1+impact:1-impact),maxNotional=b.volume>0?b.volume*open*participation:market.source==='hf-ohlcv'?0:Infinity
    let tradeQuantity=Math.min(Math.abs(delta),maxNotional/executionPrice)
    if(side==='buy')tradeQuantity=Math.min(tradeQuantity,cash/(executionPrice*(1+commission)))
    let notional=tradeQuantity*executionPrice,fee=notional*commission;const slippageCost=tradeQuantity*Math.abs(executionPrice-open);let realizedPnl:number|null=null
    if(tradeQuantity>0){if(side==='buy'){const oldCost=averageCost*quantity;cash-=notional+fee;quantity+=tradeQuantity;averageCost=quantity>0?(oldCost+notional+fee)/quantity:0}else{tradeQuantity=Math.min(tradeQuantity,quantity);notional=tradeQuantity*executionPrice;fee=notional*commission;cash+=notional-fee;realizedPnl=(executionPrice-averageCost)*tradeQuantity-fee;quantity-=tradeQuantity;if(quantity<=1e-12){quantity=0;averageCost=0}}
     trades.push({id:trades.length+1,time:b.time,side,reason:pendingReason,price:executionPrice,quantity:tradeQuantity,notional,fee,slippage_cost:slippageCost,position_after:quantity,cash_after:cash,realized_pnl:realizedPnl})}
   }
   const post=cash+receivables+quantity*open,fraction=post>0?quantity*open/post:0,remaining=Math.abs(activeTarget*post-quantity*open)
   if(Math.abs(fraction-activeTarget)<.002||remaining<Math.max(post*.001,1))rebalancing=false
  }
  const equity=cash+receivables+quantity*b.close;equityValues.push(equity);exposures.push(equity>0?quantity*b.close/equity:0);pendingTarget=portable?Math.min(target[i],maxPosition):target[i];pendingReason=reasons?.[i]??portableReason
  if(i%(bars.length>LONG_BACKTEST_BARS?16384:128)===0){context?.progress?.(.05+.8*i/bars.length,'逐根执行与资金核算');await new Promise<void>(resolve=>setTimeout(resolve,0))}
 }
 const researchCloses = (actionData ? researchBars(bars, actionData) : bars).map(bar => bar.close)
 const benchmark=researchCloses.map(close=>close*benchmarkUnits),drawdown=drawdownSeries(equityValues),{metrics,warnings}=calculateMetrics(equityValues,benchmark,trades,exposures,interval,market.asset.asset_class,initial,market.asset.exchange),regimes=regimeMetrics(equityValues,researchCloses,interval,market.asset.asset_class,market.asset.exchange),evaluation=buildEvaluation(metrics,{start:bars[0].time,end:bars.at(-1)!.time,observation_count:bars.length-1},regimes)
 if(actionData) warnings.push(`按除权日确认应收现金分红及送转股份，派息可用日计入现金。基准采用 bundle 含分红送转因子的收盘序列，成交价不复权。公司行动版本 ${actionData.version}。`)
 if(executionModel==='unified')warnings.push('统一研究口径 research-next-open/v1：框架事件回放，共用信号和成交账本；非原生股票账户，允许零股，不模拟T+1、涨跌停、印花税或分红送转。')
 warnings.unshift('所有策略信号均在当前K线收盘后生成，并在下一根K线开盘执行。')
 if(['SSE','SZSE'].includes(market.asset.exchange))warnings.push('当前通用引擎尚未完整模拟A股T+1、整手、涨跌停等规则；分钟线结果用于研究。价格复权口径以实际数据清单为准。')
 if(scheduled)warnings.push('固定金额定投使用初始可用资金，金额包含手续费；资金不足、仓位上限或流动性限制可能导致部分成交或跳过。日历时间按数据 UTC 时间计算，非交易时段顺延；K线粒度过粗时合并错过的计划，不补做多笔成交。不模拟外部自动入金。')
 if(['dca','dip_dca'].includes(strategyId)&&!custom)warnings.push('此定投模型分期提高目标仓位，只使用初始资金，不模拟外部持续入金。达到仓位上限或投入次数限制后将停止增加目标仓位；没有新买点不代表策略停止运行。')
 if(pipeline)warnings.push(`已应用策略流程：仓位上限 ${(pipeline.max_position*100).toFixed(0)}%、手续费、滑点及成交参与率；AI 审核 ${aiReviews} 次。`)
 if(aiReviews)warnings.push('AI 为当前配置模型对历史数据的审核，不是历史时点模型重放；本报告不包含 AI 的 ZKP 或 TEE 证明。')
 if(['arithmetic_grid','geometric_grid'].includes(strategyId))warnings.push('网格使用收盘确认和保守成交顺序；单根K线内的真实价格路径无法由OHLC确定。')
 if(market.source==='hf-ohlcv')warnings.push('使用固定版本Hugging Face不复权历史快照，保留零成交分钟；不混合实时来源。跨除权日结果需结合公司行动解释，数据差异不等于已获交易所核验。')
 if(market.source==='demo')warnings.unshift('当前使用明确标记的演示数据，结果不能用于真实投资判断。')
 checkCancelled(context);context?.progress?.(1,'回测完成')
 const details=context?.includeDetails!==false
 const long = bars.length > LONG_BACKTEST_BARS && !context?.fullReport
 const reportBars = long ? bars.slice(-3200) : bars
 const reportIndices = long ? Array.from({length:REPORT_POINTS}, (_, i) => Math.floor(i*(bars.length-1)/(REPORT_POINTS-1))) : bars.keys()
 const equity = details ? Array.from(reportIndices, i => ({
   time:bars[i].time,equity:equityValues[i],benchmark:benchmark[i],drawdown:Number.isFinite(drawdown[i])?drawdown[i]:0,exposure:exposures[i],
 })) : []
 if (long) warnings.push(`绩效按全部 ${bars.length.toLocaleString('zh-CN')} 根 K 线计算。报告保留首尾和定距净值点，行情展示最近 3,200 根。`)
 if (long && trades.length > REPORT_TRADES) warnings.push('成交统计使用全部成交，报告明细展示首笔和最近 12,000 笔。')
 const reportTrades = long && trades.length > REPORT_TRADES ? [trades[0], ...trades.slice(-REPORT_TRADES)] : trades
 return {bar_count:bars.length,daily_action_version:actionData?.version,execution_model:executionModel as 'native'|'unified',execution_contract:executionModel==='unified'?'research-next-open/v1':undefined,run_id:crypto.randomUUID(),created_at:new Date().toISOString(),asset:market.asset,interval,adjustment,strategy,data_source:market.source,valuation_currency:market.asset.currency,source_note:market.source_note??null,bars:details?reportBars:[],indicators:details?calculateIndicators(reportBars,3000):{},trades:reportTrades,equity,metrics,regime_metrics:regimes,evaluation,warnings}
}
