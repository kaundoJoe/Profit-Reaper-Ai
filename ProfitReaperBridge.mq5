//+------------------------------------------------------------------+
//| ProfitReaperBridge.mq5 - PROFIT REAPER AI bridge for any broker  |
//| Allow WebRequest for your ServerURL in Tools > Options > EA      |
//+------------------------------------------------------------------+
#property strict
#include <Trade\Trade.mqh>
input string Token        = "";                              // EA Token from the website
input string ServerURL    = "https://your-app.onrender.com"; // No trailing slash
input int    PollSeconds  = 1;                               // Timer interval
input string SymbolSuffix = "";                              // Optional manual suffix (auto-detected if empty)
input int    Slippage     = 20;
input long   MagicNumber  = 770077;

bool   g_exitOn = true;   // time exit: close this EA's trades after a few minutes (values come from the website Bot tab)
double g_pMin = 3, g_pMax = 5, g_lMin = 4, g_lMax = 6;
CTrade trade;
datetime lastCandles = 0;

int OnInit()
{
   if(Token=="") { Alert("ProfitReaperBridge: paste your Token in the inputs."); return INIT_PARAMETERS_INCORRECT; }
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(Slippage);
   EventSetTimer(MathMax(1,PollSeconds));
   Print("ProfitReaperBridge started. Remember to allow WebRequest for ",ServerURL);
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason){ EventKillTimer(); }

//--- HTTP helper
string Http(string method,string path,string body,int &code)
{
   char data[], result[]; string rh;
   if(body!="") { StringToCharArray(body,data,0,StringLen(body),CP_UTF8); }
   else ArrayResize(data,0);
   string headers="Content-Type: application/json\r\n";
   ResetLastError();
   code=WebRequest(method,ServerURL+path,headers,6000,data,result,rh);
   if(code==-1){ Print("WebRequest error ",GetLastError()," - allow URL in Tools>Options>Expert Advisors"); return ""; }
   return CharArrayToString(result,0,-1,CP_UTF8);
}
string Esc(string s){ StringReplace(s,"\"","'"); StringReplace(s,"\\","/"); return s; }

//--- JSON value reader (flat objects)
string JGet(const string json,const string key)
{
   int p=StringFind(json,"\""+key+"\"");
   if(p<0) return "";
   p=StringFind(json,":",p); if(p<0) return "";
   p++;
   while(p<StringLen(json) && (StringGetCharacter(json,p)==' ')) p++;
   if(StringGetCharacter(json,p)=='"'){ int e=StringFind(json,"\"",p+1); return StringSubstr(json,p+1,e-p-1); }
   int e=p;
   while(e<StringLen(json)){ ushort ch=StringGetCharacter(json,e); if(ch==','||ch=='}'||ch==']') break; e++; }
   return StringSubstr(json,p,e-p);
}

//--- find broker symbol name (handles suffixes such as m, .m, pro, c, etc.)
string ResolveSymbol(string base)
{
   if(SymbolSuffix!="" && SymbolInfoInteger(base+SymbolSuffix,SYMBOL_EXIST)) { SymbolSelect(base+SymbolSuffix,true); return base+SymbolSuffix; }
   if(SymbolInfoInteger(base,SYMBOL_EXIST)) { SymbolSelect(base,true); return base; }
   string best=""; int total=SymbolsTotal(false);
   string U=base; StringToUpper(U);
   for(int i=0;i<total;i++)
   {
      string n=SymbolName(i,false); string N=n; StringToUpper(N);
      if(StringFind(N,U)==0 && (best=="" || StringLen(n)<StringLen(best))) best=n;
   }
   if(best=="") // reverse: broker name is shorter than ours (e.g. "Volatility 10 Index" vs "Volatility 10")
      for(int i=0;i<total;i++){ string n=SymbolName(i,false); if(StringFind(base,n)==0 && StringLen(n)>=5 && StringLen(n)>StringLen(best)) best=n; }
   if(best!="") SymbolSelect(best,true);
   return best;
}

//--- strip suffix so the server knows the base symbol for candles
void SendCandles()
{
   MqlRates r[]; ArraySetAsSeries(r,false);
   int n=CopyRates(_Symbol,PERIOD_M1,0,150,r);
   if(n<50) return;
   string c="[";
   for(int i=0;i<n;i++)
   {
      if(i>0) c+=",";
      c+="{\"o\":"+DoubleToString(r[i].open,_Digits)+",\"h\":"+DoubleToString(r[i].high,_Digits)+",\"l\":"+DoubleToString(r[i].low,_Digits)+",\"c\":"+DoubleToString(r[i].close,_Digits)+"}";
   }
   c+="]";
   string base=_Symbol;
   if(SymbolSuffix!="" && StringLen(base)>StringLen(SymbolSuffix) && StringSubstr(base,StringLen(base)-StringLen(SymbolSuffix))==SymbolSuffix)
      base=StringSubstr(base,0,StringLen(base)-StringLen(SymbolSuffix));
   string body="{\"token\":\""+Token+"\",\"symbol\":\""+Esc(base)+"\",\"balance\":"+DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE),2)+
               ",\"equity\":"+DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY),2)+",\"candles\":"+c+"}";
   int code; Http("POST","/api/ea/heartbeat",body,code);
}

string PosJson()
{
   string s="[";
   int n=PositionsTotal(), cnt=0;
   for(int i=0;i<n && cnt<30;i++)
   {
      ulong t=PositionGetTicket(i);
      if(t==0) continue;
      if(cnt>0) s+=",";
      bool buy=(PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY);
      long age=(long)(TimeCurrent()-(datetime)PositionGetInteger(POSITION_TIME));
      s+="{\"id\":\""+IntegerToString((long)t)+"\",\"symbol\":\""+Esc(PositionGetString(POSITION_SYMBOL))+"\",\"type\":\""+(buy?"BUY":"SELL")+
         "\",\"volume\":"+DoubleToString(PositionGetDouble(POSITION_VOLUME),2)+",\"profit\":"+DoubleToString(PositionGetDouble(POSITION_PROFIT)+PositionGetDouble(POSITION_SWAP),2)+
         ",\"age\":"+IntegerToString(age)+",\"comment\":\""+Esc(PositionGetString(POSITION_COMMENT))+"\"}";
      cnt++;
   }
   return s+"]";
}

void Heartbeat()
{
   string body="{\"token\":\""+Token+"\",\"balance\":"+DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE),2)+
      ",\"equity\":"+DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY),2)+
      ",\"currency\":\""+AccountInfoString(ACCOUNT_CURRENCY)+"\""+
      ",\"server\":\""+Esc(AccountInfoString(ACCOUNT_SERVER))+"\""+
      ",\"company\":\""+Esc(AccountInfoString(ACCOUNT_COMPANY))+"\""+
      ",\"login\":"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+
      ",\"demo\":"+(AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_DEMO?"true":"false")+
      ",\"trades\":"+IntegerToString(PositionsTotal())+",\"positions\":"+PosJson()+"}";
   int code; string r=Http("POST","/api/ea/heartbeat",body,code);
   if(code==200)
   {
      string v=JGet(r,"exitOn"); if(v!="") g_exitOn=(v=="true");
      v=JGet(r,"pMin"); if(v!="") g_pMin=StringToDouble(v);
      v=JGet(r,"pMax"); if(v!="") g_pMax=StringToDouble(v);
      v=JGet(r,"lMin"); if(v!="") g_lMin=StringToDouble(v);
      v=JGet(r,"lMax"); if(v!="") g_lMax=StringToDouble(v);
   }
}

//--- close this EA's trades after a few minutes (profit: pMin-pMax min, loss: lMin-lMax min)
void CheckTimedExit()
{
   if(!g_exitOn) return;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong t=PositionGetTicket(i);
      if(t==0) continue;
      if(PositionGetInteger(POSITION_MAGIC)!=MagicNumber) continue;
      string sy=PositionGetString(POSITION_SYMBOL);
      double pl=PositionGetDouble(POSITION_PROFIT)+PositionGetDouble(POSITION_SWAP);
      double age=(double)(TimeCurrent()-(datetime)PositionGetInteger(POSITION_TIME))/60.0;
      double f=(double)(t%1000)/1000.0;
      double need=(pl>0)?(g_pMin+(g_pMax-g_pMin)*f):(g_lMin+(g_lMax-g_lMin)*f);
      if(age>=need)
      {
         if(trade.PositionClose(t)) Report("x"+IntegerToString((long)t),true,"TIME EXIT "+sy+" P/L "+DoubleToString(pl,2)+" after "+DoubleToString(age,1)+" min");
      }
   }
}

void Report(string id,bool ok,string msg)
{
   string body="{\"token\":\""+Token+"\",\"id\":\""+id+"\",\"ok\":"+(ok?"true":"false")+",\"msg\":\""+Esc(msg)+"\"}";
   int code; Http("POST","/api/ea/order",body,code);
}

void PlaceOrder(string json)
{
   string id=JGet(json,"id"), base=JGet(json,"symbol"), side=JGet(json,"side");
   double sl=StringToDouble(JGet(json,"sl")), tp=StringToDouble(JGet(json,"tp")), risk=StringToDouble(JGet(json,"riskPct"));
   if(risk<=0) risk=1;
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED)){ Report(id,false,"Algo trading disabled in terminal"); return; }
   string sym=ResolveSymbol(base);
   if(sym==""){ Report(id,false,"Symbol not found on broker: "+base); return; }
   bool buy=(side=="BUY");
   int dg=(int)SymbolInfoInteger(sym,SYMBOL_DIGITS);
   double ask=SymbolInfoDouble(sym,SYMBOL_ASK), bid=SymbolInfoDouble(sym,SYMBOL_BID), price=buy?ask:bid;
   double slD=StringToDouble(JGet(json,"slDist")), tpD=StringToDouble(JGet(json,"tpDist")), pt=SymbolInfoDouble(sym,SYMBOL_POINT);
   double minD=(double)SymbolInfoInteger(sym,SYMBOL_TRADE_STOPS_LEVEL)*pt*1.3+(ask-bid);
   if(slD>0){ slD=MathMax(slD,minD); sl=buy?price-slD:price+slD; }
   if(tpD>0){ tpD=MathMax(tpD,minD); tp=buy?price+tpD:price-tpD; }
   if((sl>0 && ((buy && sl>=price) || (!buy && sl<=price))) || (tp>0 && ((buy && tp<=price) || (!buy && tp>=price)))){ Report(id,false,"SL/TP invalid vs current price on "+sym); return; }
   // lot size: fixed / auto (smallest lot, grows with profit) / risk %
   string lm=JGet(json,"lotMode"); double lotIn=StringToDouble(JGet(json,"lot")), grow=StringToDouble(JGet(json,"growEvery")), baseBal=StringToDouble(JGet(json,"baseBal"));
   double step=SymbolInfoDouble(sym,SYMBOL_VOLUME_STEP), mn=SymbolInfoDouble(sym,SYMBOL_VOLUME_MIN), mx=SymbolInfoDouble(sym,SYMBOL_VOLUME_MAX);
   double bal=AccountInfoDouble(ACCOUNT_BALANCE), loss=0, lot=mn;
   bool haveLoss=(OrderCalcProfit(buy?ORDER_TYPE_BUY:ORDER_TYPE_SELL,sym,1.0,price,sl,loss) && MathAbs(loss)>0);
   if(lm=="fixed" && lotIn>0) lot=lotIn;
   else if(lm=="auto")
   {
      if(grow<=0) grow=100;
      if(baseBal<=0) baseBal=bal;
      lot=mn+step*MathMax(0.0,MathFloor((bal-baseBal)/grow));
      if(haveLoss && MathAbs(loss)*lot>bal*0.10)
      {
         lot=MathFloor(bal*0.10/MathAbs(loss)/step)*step;
         if(lot<mn){ Report(id,false,"Account too small: minimum lot risks over 10% on "+sym); return; }
      }
   }
   else if(haveLoss) lot=bal*risk/100.0/MathAbs(loss);
   if(step>0) lot=MathFloor(lot/step+0.0000001)*step;
   lot=MathMax(mn,MathMin(mx,lot));
   double mg=0;
   if(OrderCalcMargin(buy?ORDER_TYPE_BUY:ORDER_TYPE_SELL,sym,lot,price,mg) && AccountInfoDouble(ACCOUNT_MARGIN)+mg>0.30*AccountInfoDouble(ACCOUNT_EQUITY)){ Report(id,false,"Margin limit reached - basket not extended"); return; }
   sl=NormalizeDouble(sl,dg); tp=NormalizeDouble(tp,dg);
   bool ok=buy?trade.Buy(lot,sym,0,sl,tp,"ProfitReaper"):trade.Sell(lot,sym,0,sl,tp,"ProfitReaper");
   if(ok) Report(id,true,side+" "+sym+" lot "+DoubleToString(lot,2));
   else   Report(id,false,sym+" error "+IntegerToString(trade.ResultRetcode())+" "+trade.ResultRetcodeDescription());
}

void DoCloses(string r)
{
   int p=StringFind(r,"\"closes\":[");
   if(p<0) return;
   p=StringFind(r,"[",p);
   int e=StringFind(r,"]",p);
   if(e<0) return;
   string list=StringSubstr(r,p+1,e-p-1);
   StringReplace(list,"\"","");
   string parts[];
   int n=StringSplit(list,',',parts);
   for(int i=0;i<n;i++)
   {
      if(parts[i]=="") continue;
      ulong ticket=(ulong)StringToInteger(parts[i]);
      bool ok=trade.PositionClose(ticket);
      Report(parts[i],ok,(ok?"Closed #":"Close FAILED #")+parts[i]+" "+trade.ResultRetcodeDescription());
   }
}

void PollOrders()
{
   int code; string r=Http("GET","/api/ea/order?token="+Token,"",code);
   if(code!=200) return;
   DoCloses(r);
   if(StringFind(r,"\"orders\":[{")<0) return;
   int pos=StringFind(r,"\"orders\":[");
   while(true)
   {
      int s=StringFind(r,"{",pos); if(s<0) break;
      int e=StringFind(r,"}",s); if(e<0) break;
      PlaceOrder(StringSubstr(r,s,e-s+1));
      pos=e+1;
   }
}

void OnTimer()
{
   Heartbeat();
   CheckTimedExit();
   PollOrders();
   if(TimeCurrent()-lastCandles>=30){ SendCandles(); lastCandles=TimeCurrent(); }
}
