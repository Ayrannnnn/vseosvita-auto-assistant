const fs=require('fs');
const path=require('node:path');
const s=fs.readFileSync(path.join(__dirname,'../gemini-quiz-assistant.user.js'),'utf8').replaceAll('\r','');
function section(a,b) {
  const start=s.indexOf(a),end=s.indexOf(b,start);
  if(start<0||end<0) throw Error(a);
  return s.slice(start,end);
}
const core = [
  section('function sanitizeAnswer(', '\n    }\n')+'\n    }',
  section('const LETTERS_CYR','// ==================== ПОИСК ОТВЕТА ЧЕРЕЗ GEMINI'),
  fs.readFileSync(path.join(__dirname,'mobile.js'),'utf8')
].join('\n');
if(/initAntiCheat|stealthShield|spoofProto/.test(core)) throw Error('Unexpected page hooks');
const bundle='(()=>{if(window.notaMobile)return; const uiById=()=>null, isInsideUi=()=>false, savedSelectedText="", detectedQuizTopic="", showToast=()=>{}; let isAdvancing=false;\n'+core+'\n})()';
new Function(bundle);
if (require.main === module) fs.writeFileSync(path.join(__dirname,'build/assets/reader.js'),bundle);
module.exports = core;
