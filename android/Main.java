package ua.nota.study;

import android.app.*;
import android.os.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.content.*;
import android.net.Uri;
import android.view.*;
import android.widget.*;
import android.webkit.*;
import android.security.keystore.*;
import android.text.InputType;
import android.util.Base64;
import org.json.*;
import java.util.*;
import java.io.*;
import java.net.*;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import java.util.concurrent.*;
import java.nio.charset.StandardCharsets;

public class Main extends Activity {
    static final int BG=0xff191a1f, CARD=0xff292b32, WHITE=0xfff6f6f2, MUTED=0xffb8bac5, GREEN=0xffc2f784, PURPLE=0xffd2bcff;
    static final String[] SITES={"vseosvita.ua","naurok.com.ua","naurok.ua"};
    static final String API="https://generativelanguage.googleapis.com/v1beta/models";
    final Handler main=new Handler(Looper.getMainLooper());
    final ExecutorService worker=Executors.newFixedThreadPool(2);
    SharedPreferences prefs;
    LinearLayout root, browser, panel, options;
    ScrollView home;
    TextView output, site, action, next, auto, mini, status;
    WebView web;
    FrameLayout viewport;
    WebChromeClient.CustomViewCallback fullCallback;
    ProgressBar progress;
    EditText address;
    JSONObject cache=new JSONObject();
    String reader, answer="", last="", key="";
    int revision=0;
    boolean demo, busy, loop, compact, resumed;
    Runnable skip;
    int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    LinearLayout box(boolean row){
        LinearLayout l=new LinearLayout(this);
        l.setOrientation(row?LinearLayout.HORIZONTAL:LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }
    void add(LinearLayout l,View v,int w,int h,float weight,int gap){
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(w<0?w:dp(w),h<0?h:dp(h),weight);
        if(l.getOrientation()==0)p.leftMargin=dp(gap);else p.topMargin=dp(gap);
        l.addView(v,p);
    }
    void line(LinearLayout l,View v,int gap){add(l,v,-1,-2,0,gap);}
    void pad(View v,int h,int y){v.setPadding(dp(h),dp(y),dp(h),dp(y));}
    void shape(View v,int c,int radius){
        GradientDrawable d=new GradientDrawable();d.setCornerRadius(dp(radius));d.setColor(c);v.setBackground(d);
    }
    TextView text(String s,int size,int color,boolean bold){
        TextView t=new TextView(this);t.setText(s);t.setTextSize(size);t.setTextColor(color);
        if(bold)t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setGravity(Gravity.CENTER_VERTICAL);return t;
    }
    TextView btn(String s,int color,View.OnClickListener click){
        TextView t=text(s,15,color==GREEN?BG:WHITE,true);t.setGravity(Gravity.CENTER);
        shape(t,color,14);t.setMinHeight(dp(46));pad(t,7,7);t.setOnClickListener(click);
        t.setOnTouchListener((v,e)->{v.setAlpha(e.getAction()==MotionEvent.ACTION_DOWN?.68f:1f);return false;});
        return t;
    }
    void toast(String s){Toast.makeText(this,s,Toast.LENGTH_SHORT).show();}
    EditText edit(String hint){
        EditText e=new EditText(this);e.setSingleLine(true);e.setHint(hint);e.setTextSize(15);
        e.setTextColor(WHITE);e.setHintTextColor(MUTED);shape(e,CARD,12);pad(e,14,14);return e;
    }
    String read(InputStream in,int max)throws IOException{
        try(InputStream stream=in;ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[8192];int n;
            while((n=stream.read(b))!=-1){if(out.size()+n>max)throw new IOException();out.write(b,0,n);}
            return out.toString("UTF-8");
        }
    }
    @Override public void onCreate(Bundle b){
        super.onCreate(b);
        prefs=getSharedPreferences("nota",MODE_PRIVATE);
        try{reader=read(getAssets().open("reader.js"),1000000);}catch(Exception e){throw new IllegalStateException(e);}
        try{cache=new JSONObject(prefs.getString("cache","{}"));}catch(Exception ignored){}
        try{key=secret(null);}catch(Exception e){toast("Введите ключ заново");}
        root=box(false);root.setBackgroundColor(BG);
        root.setOnApplyWindowInsetsListener((v,i)->{
            v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());return i.consumeSystemWindowInsets();
        });
        if(Build.VERSION.SDK_INT>=30)getWindow().setDecorFitsSystemWindows(false);
        setContentView(root);
        home=new ScrollView(this);home.setFillViewport(true);add(root,home,-1,0,1,0);
        LinearLayout h=box(false);pad(h,22,20);h.setGravity(Gravity.TOP);home.addView(h);
        LinearLayout header=box(true);
        ImageView logo=new ImageView(this);logo.setImageDrawable(getApplicationInfo().loadIcon(getPackageManager()));add(header,logo,44,44,0,0);
        add(header,text("Nota",28,WHITE,true),0,-2,1,5);
        add(header,btn("Настройки",CARD,v->settings()),110,46,0,0);line(h,header,0);
        TextView hero=new TextView(this){
            protected void onDraw(Canvas c){
                Paint p=new Paint(1);p.setColor(0x554b782e);p.setStyle(Paint.Style.STROKE);p.setStrokeWidth(dp(1)*.5f);
                float w=getWidth(),h=getHeight();
                for(int i=0;i<26;i++){float t=i/25f;Path path=new Path();path.moveTo(w*.3f,h*1.1f);
                    path.cubicTo(w*.7f,h*(1.2f-t),w*.65f,h*(.1f+1.5f*t),w*1.05f,h*(.03f+.7f*t));c.drawPath(path,p);}
                super.onDraw(c);
            }
        };
        hero.setText("Откройте\nтренировку");hero.setTextSize(29);hero.setTextColor(BG);hero.setTypeface(Typeface.DEFAULT_BOLD);
        shape(hero,GREEN,23);pad(hero,20,23);line(h,hero,24);
        line(h,text("ПЛАТФОРМЫ",12,MUTED,true),24);
        platform(h,"Всеосвіта","https://vseosvita.ua/test");
        platform(h,"На Урок","https://naurok.com.ua/test");
        LinearLayout link=box(true);address=edit("Вставьте ссылку на тест");address.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        address.setOnEditorActionListener((v,a,e)->{open(address.getText().toString());return true;});
        add(link,address,0,52,1,0);add(link,btn("→",GREEN,v->open(address.getText().toString())),54,52,0,8);line(h,link,16);
        TextView demoBtn=btn("Пробный тест   ·   без ключа",0xff353043,v->practice());demoBtn.setTextColor(PURPLE);line(h,demoBtn,20);
        status=text("",14,MUTED,false);line(h,status,20);
        line(h,text("По запросу текст задания и изображения отправляются в Google Gemini. Проверяйте ответы перед отправкой.",13,MUTED,false),12);
        initWeb();showHome();
    }

    void platform(LinearLayout h,String name,String url){
        LinearLayout row=box(true);shape(row,CARD,14);pad(row,18,0);
        add(row,text(name,16,WHITE,true),0,50,1,0);
        add(row,text("↗",19,GREEN,false),24,50,0,0);
        row.setOnClickListener(v->open(url));line(h,row,10);
    }
    boolean trusted(String url){
        if(url==null)return false;
        Uri u=Uri.parse(url);String host=u.getHost();
        if(!"https".equals(u.getScheme())||host==null||u.getUserInfo()!=null||url.contains("\\")||(u.getPort()!=-1&&u.getPort()!=443))return false;
        for(String suffix:SITES)if(host.equals(suffix)||host.endsWith("."+suffix))return true;
        return false;
    }
    void initWeb(){
        browser=box(false);add(root,browser,-1,0,1,0);
        LinearLayout bar=box(true);pad(bar,8,5);
        add(bar,btn("Nota",BG,v->showHome()),59,44,0,0);
        site=text("",13,WHITE,true);site.setSingleLine();add(bar,site,0,44,1,7);
        add(bar,btn("↻",CARD,v->{if(demo)practice();else web.reload();}),44,44,0,5);
        add(bar,btn("•••",CARD,v->settings()),48,44,0,6);
        line(browser,bar,0);
        progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);add(browser,progress,-1,3,0,0);
        viewport=new FrameLayout(this);
        web=new WebView(this);viewport.addView(web,new FrameLayout.LayoutParams(-1,-1));
        add(browser,viewport,-1,0,1,0);
        WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);s.setBuiltInZoomControls(true);s.setDisplayZoomControls(false);
        web.setWebViewClient(new WebViewClient(){
            public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){
                if(!r.isForMainFrame())return false;
                if(trusted(r.getUrl().toString())){demo=false;return false;}
                if(r.hasGesture() && "https".equals(r.getUrl().getScheme()))
                    new AlertDialog.Builder(Main.this).setMessage("Открыть "+r.getUrl().getHost()+" во внешнем браузере?").setPositiveButton("Открыть",(d,i)->external(r.getUrl())).setNegativeButton("Отмена",null).show();
                return true;
            }
            public void onPageStarted(WebView w,String url,Bitmap icon){
                failed=false;
                if(loop && !demo && trusted(url)){revision++;busy=false;skip=null;}else stop();
                site.setText(demo?"Тренировка":Uri.parse(url).getHost());
                next.setText(!demo&&url.contains("naurok.")?"Відповісти":"Далее");
                show("Открываю…",GREEN);
            }
            public void onPageFinished(WebView w,String url){
                if(!busy && !failed)show("Готово к работе",GREEN);
                if(loop&&!busy)later(850,()->solve(false));
            }
            public void onReceivedError(WebView w,WebResourceRequest req,WebResourceError err){
                if(req.isForMainFrame()){failed=true;stop();show("Страница недоступна. Нажмите ↻",0xffffbea8);}
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            public void onShowCustomView(View view,CustomViewCallback callback){
                if(fullCallback!=null){callback.onCustomViewHidden();return;}
                fullCallback=callback;
                viewport.addView(view,new FrameLayout.LayoutParams(-1,-1));
                bar.setVisibility(View.GONE);
            }
            public void onHideCustomView(){
                if(fullCallback==null)return;
                CustomViewCallback cb=fullCallback;fullCallback=null;
                viewport.removeViewAt(1);bar.setVisibility(View.VISIBLE);
                cb.onCustomViewHidden();
            }
            public void onProgressChanged(WebView w,int n){progress.setProgress(n);progress.setVisibility(n==100?View.INVISIBLE:View.VISIBLE);}
        });
        panel=box(false);pad(panel,10,8);line(browser,panel,0);
        LinearLayout row=box(true);
        output=text("",16,BG,true);pad(output,12,9);output.setMinHeight(dp(46));output.setMaxHeight(dp(105));
        output.setMovementMethod(new android.text.method.ScrollingMovementMethod());
        output.setOnClickListener(v->{if(skip!=null){Runnable r=skip;skip=null;main.removeCallbacks(r);r.run();}else if(!answer.isEmpty())copy(answer);});
        add(row,output,0,-2,1,0);mini=btn("−",CARD,v->collapse(!compact));add(row,mini,46,46,0,7);line(panel,row,0);
        options=box(true);line(panel,options,8);
        action=btn("Решить",GREEN,v->solve(false));action.setOnLongClickListener(v->{solve(true);return true;});
        next=btn("Далее",CARD,v->{if(!busy)call("next","",false,r->{if(!r.optBoolean("sent"))toast("Кнопка недоступна");});});
        auto=btn("Авто",0xff383145,v->{if(loop||busy){stop();show("Остановлено",GREEN);}else{loop=true;auto.setText("Стоп");solve(false);}});
        add(options,action,0,48,1,0);add(options,next,0,48,1,7);add(options,auto,78,48,0,7);
    }
    boolean failed=false;
    void collapse(boolean b){compact=b;options.setVisibility(b?View.GONE:View.VISIBLE);mini.setText(b?"+":"−");}
    void copy(String s){((ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Nota",s));toast("Ответ скопирован");}
    void show(String s,int color){output.scrollTo(0,0);output.setText(s);shape(output,color,14);}
    void showHome(){
        stop();web.stopLoading();home.setVisibility(View.VISIBLE);browser.setVisibility(View.GONE);
        status.setText((key.isEmpty()?"Gemini · ключ не указан":"Gemini · ключ сохранён")+"     /     Кэш "+cache.length()+" из 300");
    }
    void external(Uri u){try{startActivity(new Intent(Intent.ACTION_VIEW,u));}catch(Exception e){toast("Браузер не найден");}}
    void begin(boolean isDemo){
        stop();demo=isDemo;failed=false;answer=last="";collapse(false);
        ((android.view.inputmethod.InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(address.getWindowToken(),0);
        home.setVisibility(View.GONE);browser.setVisibility(View.VISIBLE);
    }
    void open(String value){
        String u=value.trim();if(!u.contains("://"))u="https://"+u;
        if(!trusted(u)){toast("Нужна HTTPS-ссылка Всеосвіти или На Урок");return;}
        begin(false);web.loadUrl(u);
    }
    void practice(){
        begin(true);
        web.loadDataWithBaseURL("https://demo.invalid/",DEMO,"text/html","UTF-8",null);
    }
    static final String DEMO="<meta name=viewport content='width=device-width,initial-scale=1'><style>body{font:17px sans-serif;color:#20252c;background:#f7f8f3;margin:24px}h2{font-size:23px}label,button,input[type=text]{display:block;padding:14px;background:white;border:1px solid #ccc;border-radius:12px;margin:9px 0;font-size:17px}button{background:#24252a;color:white;width:100%}input{accent-color:#568525}small{color:#536353}</style>"
        +"<main></main><script>let i=0;const qs=['Сколько будет 6 × 7?','Столица Украины на украинском языке','Выберите чётные числа'];"
        +"function render(){let m=document.querySelector('main');if(i===3){m.innerHTML='<h2>Готово · 3 из 3</h2><p>Тренировка завершена.</p>';return}"
        +"let opts=i===1?'<input type=text placeholder=Ответ>':(i===0?[36,42,48]:[2,3,4]).map((v,k)=>'<label><input name=q type='+(i?'checkbox':'radio')+' value='+v+'> '+v+'</label>').join('');"
        +"m.innerHTML='<small>ПРОБНЫЙ ТЕСТ　/　'+(i+1)+' ИЗ 3</small><section class=question-item data-quest_type='+[1,3,2][i]+'><h2 class=v-test-questions-title>'+qs[i]+'</h2>'+opts+'</section><button class=v-blue-button-test onclick=check()>Далі</button><p id=msg></p>'}"
        +"function check(){let val=i===1?document.querySelector('input').value.trim():Array.from(document.querySelectorAll(':checked')).map(e=>e.value).join(',');if(val===['42','Київ','2,4'][i]){i++;render()}else document.querySelector('#msg').innerText='Попробуйте ещё раз'}render()</script>";

    interface Done{void accept(JSONObject r);}
    void stop(){revision++;loop=busy=false;skip=null;last="";auto.setText("Авто");}
    void fail(String s){stop();answer="";show(s,0xffffc6aa);}
    void later(int delay,Runnable r){
        int rev=revision;
        main.postDelayed(()->{if(rev==revision&&resumed)r.run();},delay);
    }
    boolean allowed(){return resumed && (demo || trusted(web.getUrl()));}
    void call(String method,String raw,boolean fill,Done done){
        if(!allowed()){fail("Откройте тест в Nota");return;}
        int rev=revision;
        web.evaluateJavascript(reader+";window.notaMobile.start("+JSONObject.quote(method)+","+JSONObject.quote(raw)+","+fill+")",id->{
            if(revision!=rev)return;
            if(id==null||!id.matches("[0-9]+")){fail("Не удалось прочитать страницу");return;}
            poll(id,rev,0,done);
        });
    }
    void poll(String id,int rev,int attempt,Done done){
        if(rev!=revision||!allowed())return;
        web.evaluateJavascript("window.notaMobile.poll("+id+")",value->{
            if(rev!=revision)return;
            if(value==null||"null".equals(value)){
                if(attempt>140)fail("Превышено время ожидания");
                else later(80,()->poll(id,rev,attempt+1,done));
                return;
            }
            try{
                JSONObject r=new JSONObject(value);
                if(r.has("error"))fail(r.getString("error"));else done.accept(r);
            }catch(Exception e){fail("Не удалось обработать ответ");}
        });
    }
    void solve(boolean fresh){
        if(busy)return;
        if(!demo && key.isEmpty()){stop();settings();return;}
        busy=true;auto.setText("Стоп");answer="";show("Читаю вопрос…",PURPLE);
        call("read","",false,q->{
            String sig=q.optString("signature");
            if(loop && sig.equals(last)){fail("Вопрос не изменился");return;}
            if(loop)last=sig;
            if(q.optInt("missing")>0)toast("Часть изображений недоступна");
            if(demo){
                String t=q.optString("text");
                String sample=t.contains("Столица")?"[\"Київ\"]":t.contains("чётные")?"[1,3]":"[2]";
                later(350,()->deliver(q,sample,false));return;
            }
            if(!fresh && prefs.getBoolean("remember",true)&&cache.has(sig)){
                deliver(q,cache.optString(sig),true);return;
            }
            int rev=revision;
            show("Gemini · поиск ответа…",PURPLE);
            String token=key;
            worker.execute(()->{
                try{
                    String raw=request(q,token);
                    main.post(()->{if(revision==rev)deliver(q,raw,false);});
                }catch(Exception e){
                    main.post(()->{if(revision==rev)fail(e instanceof ApiError?e.getMessage():"Проверьте подключение к сети");});
                }
            });
        });
    }
    void deliver(JSONObject q,String raw,boolean cached){
        Runnable task=()->{
            skip=null;
            boolean fill=loop||prefs.getBoolean("fill",true);
            call("answer",raw,fill,r->{
                answer=r.optString("display");
                show((cached?"Кэш · ":"")+answer,GREEN);
                if(!demo&&!cached&&!r.optBoolean("unverified")&&prefs.getBoolean("remember",true)){
                    try{
                        cache.put(q.getString("signature"),raw);
                        while(cache.length()>300)cache.remove(cache.keys().next());
                        saveCache();
                    }catch(Exception ignored){}
                }
                if(!r.optBoolean("applied")||!(loop||prefs.getBoolean("advance",false))){
                    if(loop||fill&&!q.optBoolean("preview")&&!r.optBoolean("applied"))toast("Проверьте ответ вручную");
                    stop();return;
                }
                later(850,()->call("submit","",false,v->{
                    if(!loop){stop();return;}
                    waitForQuestion(0);
                }));
            });
        };
        if(prefs.getBoolean("delay",false)){
            show("Пауза · нажмите для пропуска",PURPLE);
            skip=task;later(1800,task);
        }else task.run();
    }
    void waitForQuestion(int n){
        if(!loop)return;
        if(demo)web.evaluateJavascript("document.body.innerText.includes('Тренировка завершена')",r->{
            if(loop&&"true".equals(r)){stop();show("Тренировка завершена",GREEN);}
        });
        if(n>=14){stop();toast("Проверьте переход к следующему вопросу");return;}
        later(400,()->call("changed","",false,r->{
            if(r.optBoolean("changed")){busy=false;solve(false);}else waitForQuestion(n+1);
        }));
    }
    static class ApiError extends Exception { ApiError(String msg){super(msg);} }
    JSONObject google(String path,String token,JSONObject data)throws Exception{
        HttpURLConnection c=(HttpURLConnection)new URL(API+path).openConnection();
        c.setConnectTimeout(10000);c.setReadTimeout(35000);c.setInstanceFollowRedirects(false);
        c.setRequestProperty("x-goog-api-key",token);
        try{
            if(data!=null){
                c.setRequestMethod("POST");c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json");
                try(OutputStream o=c.getOutputStream()){o.write(data.toString().getBytes(StandardCharsets.UTF_8));}
            }
            int code=c.getResponseCode();
            if(code!=200)throw new ApiError("Gemini · HTTP "+code+(code==429?" · лимит запросов":code==403||code==400?" · проверьте ключ и модель":""));
            return new JSONObject(read(c.getInputStream(),3000000));
        }finally{c.disconnect();}
    }
    List<String> models(String token)throws Exception{
        JSONArray arr=google("?pageSize=100",token,null).getJSONArray("models");
        List<String> names=new ArrayList<>();
        for(int i=0;i<arr.length();i++){
            JSONObject m=arr.getJSONObject(i);
            String name=m.getString("name").replaceFirst("^models/","");
            if(name.matches("gemini-[a-zA-Z0-9.-]+")&&m.optString("supportedGenerationMethods").contains("generateContent")&&!name.matches(".*(tts|audio|live|image|robotic|computer-use).*"))names.add(name);
        }
        Collections.sort(names,(a,b)->Integer.compare(rank(a),rank(b)));
        return names;
    }
    int rank(String n){return (n.contains("lite")?0:n.contains("flash")?2:5)+(n.contains("preview")?1:0);}
    String request(JSONObject q,String token)throws Exception{
        String preference=prefs.getString("model","").trim();
        List<String> names=new ArrayList<>();
        if(!preference.isEmpty())names.add(preference);
        else names=models(token);
        if(names.isEmpty())throw new ApiError("Нет доступных моделей Gemini");
        JSONArray parts=new JSONArray().put(new JSONObject().put("text","Розв'яжи навчальне завдання. "+q.getString("rule")+"\n"+q.getString("text")));
        JSONArray imgs=q.getJSONArray("images");
        for(int i=0;i<imgs.length();i++)parts.put(imgs.get(i));
        JSONObject config=new JSONObject().put("temperature",0.1).put("maxOutputTokens",prefs.getBoolean("deep",false)?8192:4096);
        if(q.optBoolean("json"))config.put("responseMimeType","application/json");
        if(q.optBoolean("singleChoice")) {
            config.put("responseSchema",new JSONObject().put("type","ARRAY")
                .put("items",new JSONObject().put("type","INTEGER")).put("minItems",1).put("maxItems",1));
        }
        JSONObject data=new JSONObject().put("contents",new JSONArray().put(new JSONObject().put("parts",parts))).put("generationConfig",config);
        ApiError error=new ApiError("Ответ Gemini пуст");
        for(String model:names.subList(0,Math.min(names.size(),4))){
            try{
                JSONObject response=google("/"+model+":generateContent",token,data);
                JSONArray p=response.getJSONArray("candidates").getJSONObject(0).getJSONObject("content").getJSONArray("parts");
                StringBuilder out=new StringBuilder();
                for(int i=0;i<p.length();i++)if(!p.getJSONObject(i).optBoolean("thought"))out.append(p.getJSONObject(i).optString("text"));
                if(out.length()>0)return out.toString().trim();
            }catch(ApiError e){error=e;if(e.getMessage().contains("403"))throw e;}
            catch(JSONException ex){throw new ApiError("Gemini не вернул ответ");}
        }
        throw error;
    }
    String secret(String value)throws Exception{
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
        String alias="notaGemini";
        if(!store.containsAlias(alias)){
            KeyGenerator generator=KeyGenerator.getInstance("AES","AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
            generator.generateKey();
        }
        SecretKey k=(SecretKey)store.getKey(alias,null);
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        if(value!=null){
            cipher.init(Cipher.ENCRYPT_MODE,k);
            String encrypted=Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP);
            prefs.edit().putString("token",encrypted).putString("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP)).apply();
            return value;
        }
        if(!prefs.contains("token"))return "";
        cipher.init(Cipher.DECRYPT_MODE,k,new GCMParameterSpec(128,Base64.decode(prefs.getString("iv",""),Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(prefs.getString("token",""),Base64.NO_WRAP)),StandardCharsets.UTF_8);
    }
    void toggle(LinearLayout l,String name,String caption,boolean initial){
        Switch s=new Switch(this);s.setText(caption);s.setTextColor(WHITE);s.setTextSize(15);
        s.setChecked(prefs.getBoolean(name,initial));s.setOnCheckedChangeListener((v,on)->prefs.edit().putBoolean(name,on).apply());
        add(l,s,-1,46,0,0);
    }
    void saveCache(){prefs.edit().putString("cache",cache.toString()).apply();}
    void settings(){
        stop();
        Dialog dialog=new Dialog(this,android.R.style.Theme_Material_NoActionBar);
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        ScrollView scroll=new ScrollView(this);scroll.setBackgroundColor(BG);
        LinearLayout l=box(false);pad(l,20,24);scroll.addView(l);
        line(l,text("Настройки",27,WHITE,true),0);
        line(l,text("NOTA   /   ANDROID   10.9.3",12,GREEN,true),5);
        EditText input=edit("Ключ Gemini API");
        input.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);input.setText(key);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);line(l,input,18);
        TextView help=text("Получить ключ в Google AI Studio  ↗",14,GREEN,false);
        help.setOnClickListener(v->external(Uri.parse("https://aistudio.google.com/app/apikey")));line(l,help,12);
        EditText model=edit("Автовыбор модели");model.setText(prefs.getString("model",""));line(l,model,16);
        line(l,btn("Проверить ключ и выбрать модель",CARD,v->{
            String token=input.getText().toString().trim();
            if(token.isEmpty()){toast("Сначала вставьте ключ");return;}
            toast("Проверяю доступ…");
            worker.execute(()->{
                try{
                    List<String> list=models(token);list.add(0,"Автовыбор");
                    main.post(()->{if(dialog.isShowing())new AlertDialog.Builder(this).setTitle("Модели Gemini").setItems(list.toArray(new String[0]),(d,i)->model.setText(i==0?"":list.get(i))).show();});
                }catch(Exception e){main.post(()->toast(e instanceof ApiError?e.getMessage():"Не удалось подключиться"));}
            });
        }),8);
        line(l,text("ДЕЙСТВИЯ",12,MUTED,true),20);
        toggle(l,"fill","Выбирать ответ",true);toggle(l,"advance","Переходить дальше",false);
        toggle(l,"delay","Пауза перед заполнением",false);toggle(l,"deep","Увеличить лимит ответа",false);
        toggle(l,"remember","Сохранять ответы",true);
        line(l,text("«Авто» включает заполнение и переходы до остановки. Удерживайте «Решить» для повтора без кэша. Нажмите на ответ, чтобы скопировать его.",13,MUTED,false),10);
        line(l,text("КЭШ   /   "+cache.length()+" ИЗ 300",12,MUTED,true),18);
        LinearLayout tools=box(true);line(l,tools,9);
        add(tools,btn("Экспорт",CARD,v->startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json").putExtra(Intent.EXTRA_TITLE,"nota-cache.json").addCategory(Intent.CATEGORY_OPENABLE),1)),0,46,1,0);
        add(tools,btn("Импорт",CARD,v->startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("application/json").addCategory(Intent.CATEGORY_OPENABLE),2)),0,46,1,6);
        add(tools,btn("Очистить",CARD,v->new AlertDialog.Builder(this).setMessage("Удалить кэш ответов?").setPositiveButton("Удалить",(d,i)->{cache=new JSONObject();saveCache();toast("Кэш очищен");}).setNegativeButton("Отмена",null).show()),0,46,1,6);
        line(l,btn("Сохранить и закрыть",GREEN,v->{
            String name=model.getText().toString().trim(), token=input.getText().toString().trim();
            if(!name.isEmpty()&&!name.matches("gemini-[a-zA-Z0-9.-]+")){toast("Введите идентификатор модели gemini-…");return;}
            try{key=secret(token);}catch(Exception e){toast("Не удалось сохранить ключ");return;}
            prefs.edit().putString("model",name).apply();dialog.dismiss();
        }),16);
        dialog.setOnDismissListener(d->{if(home.getVisibility()==View.VISIBLE)showHome();});
        dialog.setContentView(scroll);dialog.show();
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(result!=RESULT_OK||data==null||data.getData()==null)return;
        Uri uri=data.getData();
        try{
            if(code==1){
                try(OutputStream out=getContentResolver().openOutputStream(uri,"wt")){
                    out.write(new JSONObject().put("schemaVersion","vseosvita_qa_cache_v2").put("cache",cache).toString().getBytes(StandardCharsets.UTF_8));
                }
                toast("Экспорт завершён");
            }else if(code==2){
                JSONObject items=new JSONObject(read(getContentResolver().openInputStream(uri),4000000)).getJSONObject("cache");
                Iterator<String> keys=items.keys();int n=0;
                while(keys.hasNext()&&n<300){
                    String k=keys.next();Object val=items.get(k);
                    if(val instanceof String && k.length()<100000 && ((String)val).length()<32000){cache.put(k,val);n++;}
                }
                while(cache.length()>300)cache.remove(cache.keys().next());
                saveCache();toast("Импортировано: "+n);
            }
        }catch(Exception e){toast("Не удалось обработать файл");}
    }
    @Override public void onBackPressed(){
        if(fullCallback!=null){web.getWebChromeClient().onHideCustomView();return;}
        if(browser.getVisibility()!=View.VISIBLE){super.onBackPressed();return;}
        if(!demo && web.canGoBack() && trusted(web.copyBackForwardList().getItemAtIndex(web.copyBackForwardList().getCurrentIndex()-1).getUrl()))web.goBack();
        else showHome();
    }
    @Override protected void onResume(){super.onResume();resumed=true;web.onResume();}
    @Override protected void onPause(){resumed=false;if(busy)show("Запрос остановлен",GREEN);stop();web.onPause();super.onPause();}
    @Override protected void onDestroy(){main.removeCallbacksAndMessages(null);worker.shutdownNow();browser.removeView(web);web.destroy();super.onDestroy();}
}
