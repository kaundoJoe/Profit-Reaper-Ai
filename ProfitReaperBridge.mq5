//+------------------------------------------------------------------+
//| ProfitReaperBridge.mq5 - receives orders from Profit Reaper      |
//| MT5: Tools > Options > Expert Advisors > Allow WebRequest for    |
//| listed URL > add your ServerURL. Then attach to any chart.       |
//+------------------------------------------------------------------+
#property strict
#property version "1.00"
#include <Trade\Trade.mqh>

input string ServerURL   = "https://profit-reaper-ai.onrender.com"; // no trailing slash
input string Token       = "";      // from the MT5 tab on the Pro page
input int    PollSeconds = 3;
input int    Slippage    = 30;      // points
input long   MagicNumber = 777001;
input double MaxLots     = 1.0;     // safety cap per order

CTrade trade;
datetime lastHb = 0;

int OnInit()
{
   if(StringLen(Token) < 8){ Print("ProfitReaperBridge: set the Token input."); return INIT_PARAMETERS_INCORRECT; }
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(Slippage);
   EventSetTimer(PollSeconds);
   Print("ProfitReaperBridge started. Server: ", ServerURL);
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason){ EventKillTimer(); }

string Http(string path)
{
   char post[], res[]; string hdr;
   string url = ServerURL + path;
   ResetLastError();
   int code = WebRequest("GET", url, "", 10000, post, res, hdr);
   if(code != 200){ Print("WebRequest failed code=", code, " err=", GetLastError(), " (allow the URL in Options > Expert Advisors)"); return ""; }
   return CharArrayToString(res, 0, -1, CP_UTF8);
}
string Enc(string s){ StringReplace(s," ","%20"); StringReplace(s,"|","-"); return s; }

string FindSymbol(string want)
{
   if(SymbolSelect(want, true)) return want;
   string t = want; StringReplace(t, " ", "");
   if(SymbolSelect(t, true)) return t;
   string u = want; StringReplace(u, "/", "");
   if(SymbolSelect(u, true)) return u;
   int n = SymbolsTotal(false);
   string w = want; StringToLower(w);
   for(int i = 0; i < n; i++)
   {
      string s = SymbolName(i, false), l = s; StringToLower(l);
      if(StringFind(l, w) == 0){ if(SymbolSelect(s, true)) return s; }
   }
   return "";
}

void Report(string id, bool ok, ulong ticket, string msg)
{
   Http("/api/ea/report?t=" + Token + "&id=" + id + "&st=" + (ok ? "ok" : "fail") + "&tk=" + (string)ticket + "&msg=" + Enc(msg));
}

void Execute(string id, string sym, string side, double lots, double sl, double tp)
{
   string s = FindSymbol(sym);
   if(s == ""){ Report(id, false, 0, "Symbol not found: " + sym); return; }
   double minL = SymbolInfoDouble(s, SYMBOL_VOLUME_MIN), maxL = SymbolInfoDouble(s, SYMBOL_VOLUME_MAX), step = SymbolInfoDouble(s, SYMBOL_VOLUME_STEP);
   if(lots > MaxLots) lots = MaxLots;
   if(step > 0) lots = MathFloor(lots / step + 0.0000001) * step;
   if(lots < minL) lots = minL;
   if(lots > maxL) lots = maxL;
   int dg = (int)SymbolInfoInteger(s, SYMBOL_DIGITS);
   MqlTick tk; if(!SymbolInfoTick(s, tk)){ Report(id, false, 0, "No price for " + s); return; }
   double stopsLvl = SymbolInfoInteger(s, SYMBOL_TRADE_STOPS_LEVEL) * SymbolInfoDouble(s, SYMBOL_POINT);
   bool buy = (side == "BUY");
   double px = buy ? tk.ask : tk.bid;
   if(sl > 0 && MathAbs(px - sl) < stopsLvl) sl = buy ? px - stopsLvl : px + stopsLvl;
   if(tp > 0 && MathAbs(px - tp) < stopsLvl) tp = buy ? px + stopsLvl : px - stopsLvl;
   sl = sl > 0 ? NormalizeDouble(sl, dg) : 0; tp = tp > 0 ? NormalizeDouble(tp, dg) : 0;
   trade.SetTypeFillingBySymbol(s);
   bool ok = buy ? trade.Buy(lots, s, 0, sl, tp, "ProfitReaper") : trade.Sell(lots, s, 0, sl, tp, "ProfitReaper");
   if(ok && (trade.ResultRetcode() == TRADE_RETCODE_DONE || trade.ResultRetcode() == TRADE_RETCODE_PLACED))
      Report(id, true, trade.ResultOrder(), "Filled " + DoubleToString(lots, 2) + " " + s);
   else
      Report(id, false, 0, "Rejected: " + trade.ResultRetcodeDescription());
}

void OnTimer()
{
   if(TimeCurrent() - lastHb >= 20)
   {
      Http("/api/ea/hb?t=" + Token + "&acc=" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "&bal=" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + "&eq=" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2));
      lastHb = TimeCurrent();
   }
   string r = Http("/api/ea/poll?t=" + Token);
   if(r == "") return;
   string lines[]; int n = StringSplit(r, '\n', lines);
   for(int i = 0; i < n; i++)
   {
      string f[]; if(StringSplit(lines[i], '|', f) < 6) continue;
      Execute(f[0], f[1], f[2], StringToDouble(f[3]), StringToDouble(f[4]), StringToDouble(f[5]));
   }
}
