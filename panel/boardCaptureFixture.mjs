export const clone = value => JSON.parse(JSON.stringify(value));
export const GROUPS = ['DIGEST','HMAC','SYMMETRIC','ASYMMETRIC','KDF','FILE_OPEN','FILE_WRITE','FILE_READ','FILE_MMAP','FILE_UNLINK','FILE_RENAME','SYS_DLOPEN','SYS_DLSYM','EVP','KEYCHAIN','ENV_PROBE','NETWORK'];
const catalogue = GROUPS.map(id => ({ id, title:id, methods:[id+'_a',id+'_b'], leaves:[{id:id+'_a',title:'A',methods:[id+'_a']},{id:id+'_b',title:'B',methods:[id+'_b']}], ...((id.startsWith('FILE_') || id==='NETWORK')?{dependencies:['close']}:{}) }));
export function fixture() {
  const settings={schemaVersion:2,capture:{groups:Object.fromEntries(catalogue.map(group=>[group.id,{enabled:group.id!=='HMAC',leaves:{[group.id+'_a']:true,[group.id+'_b']:false}}]))},noise:{crypto:{enabled:false,patterns:[]},sys:{enabled:true,patterns:['own']}},spoof:{jb:{on:false,paths:[],schemes:[],images:[]},anti_debug:{on:false},device:{on:false,hw_machine:'',hw_model:'',os_version:'',device_name:'',idfv:'',idfa:''}},logging:{maxEntries:2000,maxFileBytes:52428800}};
  return update({ok:true,bundleId:'com.fixture',revision:'r1',settings,status:'applied',processGenerations:['g1'],catalogue:clone(catalogue),maxDocumentBytes:24576,processes:[]},settings,'r1');
}
export function update(base,settings,revision='r2') {
  return {...clone(base),settings:clone(settings),revision,processes:base.processGenerations.map((g,i)=>({pid:101+i,processGeneration:g,agentBuild:'fixture',applied:true,settings:clone(settings),appliedRevision:revision,bindings:Object.fromEntries([...catalogue.flatMap(g=>g.methods),'close'].map(method=>[method,true]))}))};
}
export const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
