"""Run in the pinned image. Mock only HTTP; keep its installed SDK and source real."""
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx
from openai import AsyncOpenAI
import bounded_openai as bounded
import source_context

BASE=Path(__file__).parent

def load_patched(name, relative):
    spec=importlib.util.spec_from_file_location(name, BASE/'patched'/relative)
    module=importlib.util.module_from_spec(spec)
    sys.modules[name]=module
    spec.loader.exec_module(module)
    return module

import api.clients
sys.modules['api.clients.bounded_openai']=bounded
sys.modules['api.clients.source_context']=source_context
import api.chat
streaming=load_patched('api.chat._stream','api/chat/_stream.py')
api.chat.ChatStreamer=streaming.ChatStreamer
research=load_patched('api.services.research','api/services/research.py')
import api.services.wiki
tasks=load_patched('api.services.wiki.tasks','api/services/wiki/tasks.py')

class SDKTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.root.chmod(0o700)
        self.ledger=self.root/'run.sqlite3';bounded.initialize(self.ledger)
        self.key=self.root/'key';self.key.write_text('public-synthetic-key-not-real');self.key.chmod(0o600)
        self.requests=[];self.behavior='complete';self.count=100
        self.response_text='<wiki_structure><title>Test</title><description>Public synthetic</description><pages><page id="p1"><title>Overview</title><description>Overview</description><importance>high</importance><file_paths><file_path>README.md</file_path></file_paths><related_pages/></page></pages></wiki_structure>'
        self.client=AsyncOpenAI(api_key='public-synthetic-key-not-real',base_url=bounded.ORIGIN,max_retries=0,http_client=httpx.AsyncClient(transport=httpx.MockTransport(self.http),trust_env=False))
        self.factory=patch.object(bounded,'make_client',return_value=self.client);self.factory.start()
        self.env=patch.dict(os.environ,{'DEEPWIKI_EMBEDDER_TYPE':'ollama'},clear=False);self.env.start()
    async def asyncTearDown(self):
        self.factory.stop();self.env.stop();await self.client.close();self.temp.cleanup()
    def http(self, request):
        body=json.loads(request.content);self.requests.append((request.url.path,body))
        self.assertEqual(request.url.host,'api.openai.com')
        self.assertEqual(body['model'],'gpt-6.2-sol')
        self.assertEqual(body['reasoning'],{'effort':'low'})
        self.assertNotIn('temperature',body);self.assertNotIn('top_p',body)
        if request.url.path=='/v1/responses/input_tokens':
            if self.behavior=='count401': return httpx.Response(401,headers={'x-request-id':'req_synthetic_safe'},json={'error':{'message':'SENSITIVE_ERROR_MARKER','type':'invalid_request_error','code':'invalid_api_key'}})
            return httpx.Response(200,json={'object':'response.input_tokens','input_tokens':self.count})
        self.assertEqual(request.url.path,'/v1/responses')
        self.assertEqual(body['max_output_tokens'],16384);self.assertEqual(body['service_tier'],'default');self.assertIs(body['store'],False)
        self.assertEqual(body['input'],self.requests[0][1]['input'])
        if self.behavior=='500': return httpx.Response(500,json={'error':{'message':'SENSITIVE_ERROR_MARKER','type':'server_error'}})
        if self.behavior=='redirect': return httpx.Response(307,headers={'location':'https://example.invalid/secret-collector'})
        delta={'type':'response.output_text.delta','delta':self.response_text,'item_id':'msg_test','output_index':0,'content_index':0,'sequence_number':1,'logprobs':[]}
        response={'id':'resp_synthetic','object':'response','created_at':1795820000,'status':self.behavior if self.behavior in ('failed','incomplete') else 'completed','model':'gpt-6.2-sol','service_tier':'default','output':[],'usage':{'input_tokens':100,'output_tokens':50,'total_tokens':150,'input_tokens_details':{'cached_tokens':0},'output_tokens_details':{'reasoning_tokens':0}}}
        if self.behavior=='wrong-model':response['model']='other-model'
        if self.behavior=='bad-usage':response['usage']['output_tokens']=20000
        if self.behavior=='wrong-tier':response['service_tier']='priority'
        events=[delta]
        if self.behavior!='cutoff':events.append({'type':'response.'+response['status'],'response':response,'sequence_number':2})
        return httpx.Response(200,headers={'content-type':'text/event-stream'},content=''.join('event: '+e['type']+'\ndata: '+json.dumps(e)+'\n\n' for e in events))
    async def run_generation(self):
        with bounded.wiki_scope(bounded.PUBLIC_REPO):
            return await bounded.generate('Public synthetic prompt',enabled=True,ledger_path=self.ledger,key_path=self.key)
    async def test_sdk_count_and_complete_responses_preserve_structured_xml(self):
        result=await self.run_generation()
        parsed=tasks.parse_wiki_structure(result,comprehensive=False)
        self.assertEqual(bounded.validate_structure(parsed).pages[0].id,'p1')
        with bounded.Ledger(self.ledger) as ledger:
            self.assertEqual(ledger.summary(),{'attempts':1,'reserved_microusd':327680,'blocked':False})
        self.assertEqual(len(self.requests),2)
    async def test_authentication_diagnostic_preserves_status_without_body_or_charge(self):
        self.behavior='count401'
        with self.assertRaises(bounded.Blocked) as caught:await self.run_generation()
        message=str(caught.exception)
        self.assertIn('authentication',message);self.assertIn('HTTP 401',message)
        self.assertIn('req_synthetic_safe',message);self.assertNotIn('SENSITIVE_ERROR_MARKER',message)
        with bounded.Ledger(self.ledger) as ledger:self.assertEqual(ledger.summary()['attempts'],0)
        self.assertEqual(len(self.requests),1)
    async def test_oversized_input_sends_no_generation(self):
        self.count=32769
        with self.assertRaises(bounded.Blocked):await self.run_generation()
        self.assertEqual([p for p,_ in self.requests],['/v1/responses/input_tokens'])
        with bounded.Ledger(self.ledger) as ledger:self.assertEqual(ledger.summary()['attempts'],0)
    async def test_failed_incomplete_cutoff_and_invalid_usage_block_without_output(self):
        for behavior in ['failed','incomplete','cutoff','wrong-model','bad-usage','wrong-tier','500','redirect']:
            with self.subTest(behavior=behavior):
                self.behavior=behavior;self.requests=[]
                self.ledger=self.root/(behavior+'.sqlite3');bounded.initialize(self.ledger)
                # Each SDK instance owns and closes its real HTTP client.
                self.client=AsyncOpenAI(api_key='public-synthetic-key-not-real',base_url=bounded.ORIGIN,max_retries=0,http_client=httpx.AsyncClient(transport=httpx.MockTransport(self.http),trust_env=False))
                self.factory.stop();self.factory=patch.object(bounded,'make_client',return_value=self.client);self.factory.start()
                with self.assertRaises(bounded.Blocked) as caught:await self.run_generation()
                self.assertNotIn('SENSITIVE_ERROR_MARKER',str(caught.exception))
                with bounded.Ledger(self.ledger) as ledger:
                    self.assertTrue(ledger.summary()['blocked'])
                    self.assertEqual(ledger.summary()['reserved_microusd'],327680)
                self.assertEqual(len(self.requests),2)
    async def test_cloud_ask_and_wrong_repo_never_contact_provider(self):
        with self.assertRaises(bounded.Blocked):
            await research.research_chat(SimpleNamespace(provider='openai',repo_url=bounded.PUBLIC_REPO,model=bounded.MODEL))
        self.assertEqual(self.requests,[])
        task=SimpleNamespace(request=SimpleNamespace(provider='openai',repo_url='https://github.com/other/private',token=None),status=None,error=None)
        await tasks.generate_repo_wiki(task)
        self.assertEqual(task.status,tasks.TaskStatus.FAILED)
        self.assertEqual(self.requests,[])
    async def test_page_failure_stops_queue_without_retry_or_error_placeholder(self):
        task=SimpleNamespace(request=SimpleNamespace(provider='openai'),current_page_ids=[],pages_done=0)
        structure=SimpleNamespace(pages=[SimpleNamespace(id='a'),SimpleNamespace(id='b')])
        called=[]
        async def fail(task,page):
            called.append(page.id);raise bounded.Blocked('safe')
        with patch.object(tasks,'_generate_page',side_effect=fail):
            with self.assertRaises(bounded.Blocked):await tasks._generate_pages(task,structure)
        self.assertEqual(called,['a'])
    async def test_full_research_path_uses_local_retrieval_and_bounded_streamer(self):
        from api.schemas import ChatCompletionRequest, ChatMessage
        from api.config import OpenAIClient
        document=SimpleNamespace(meta_data={"file_path":"README.md","start_line":1,"end_line":2},text="Synthetic local source context")
        class Retriever:
            async def acall(self, *args, **kwargs):
                return [SimpleNamespace(documents=[document])]
        async def prepared(*args, **kwargs):return Retriever()
        original_generate=bounded.generate
        async def configured(prompt):
            return await original_generate(prompt,enabled=True,ledger_path=self.ledger,key_path=self.key)
        request=ChatCompletionRequest(repo_url=bounded.PUBLIC_REPO,type='github',provider='openai',model=bounded.MODEL,language='en',messages=[ChatMessage(role='user',content='Write a public overview')])
        with patch.object(research,'prepare_repo_index',side_effect=prepared), patch.object(research,'repo_index_exist',return_value=True), patch.dict(research.configs['providers'],{'openai':{'model_client':OpenAIClient,'default_model':bounded.MODEL,'models':{bounded.MODEL:{}}}}), patch.object(bounded,'generate',side_effect=configured):
            with bounded.wiki_scope(bounded.PUBLIC_REPO):
                output=[part async for part in await research.research_chat(request)]
        self.assertEqual(output,[self.response_text])
        self.assertIn('Synthetic local source context',self.requests[0][1]['input'])
    async def test_failed_local_retrieval_sends_no_cloud_request(self):
        from api.schemas import ChatCompletionRequest, ChatMessage
        class Retriever:
            async def acall(self,*args,**kwargs):raise RuntimeError('synthetic missing embedding model')
        async def prepared(*args,**kwargs):return Retriever()
        request=ChatCompletionRequest(repo_url=bounded.PUBLIC_REPO,type='github',provider='openai',model=bounded.MODEL,language='en',messages=[ChatMessage(role='user',content='Write an overview')])
        with patch.object(research,'prepare_repo_index',side_effect=prepared),patch.object(research,'repo_index_exist',return_value=True):
            with bounded.wiki_scope(bounded.PUBLIC_REPO):
                with self.assertRaises(bounded.Blocked):await research.research_chat(request)
        self.assertEqual(self.requests,[])
    async def test_real_rag_constructor_does_not_require_an_openai_environment_key(self):
        from api.rag.rag import RAG
        from adalflow.components.model_client.openai_client import OpenAIClient
        with patch.dict(os.environ,{'DEEPWIKI_EMBEDDER_TYPE':'ollama'},clear=False),patch('api.rag.rag.check_ollama_model_exists',return_value=True),patch.object(OpenAIClient,'__init__',side_effect=AssertionError('OpenAI client instantiated before bounded adapter')):
            os.environ.pop('OPENAI_API_KEY',None)
            rag=RAG(provider='openai',model=bounded.MODEL)
            self.assertEqual(rag.embedder_type,'ollama')
    async def test_empty_oversized_duplicate_structures_refused(self):
        for pages in [[],[SimpleNamespace(id=str(i)) for i in range(14)],[SimpleNamespace(id='a'),SimpleNamespace(id='a')]]:
            with self.assertRaises(bounded.Blocked):bounded.validate_structure(SimpleNamespace(pages=pages))

    async def test_page_uses_explicit_files_instead_of_unrelated_rag(self):
        from api.schemas import WikiPage
        from api.config import OpenAIClient
        (self.root/'a.ts').write_text('export const first = 1;\nexport const second = 2;\n')
        request=SimpleNamespace(repo_url=str(self.root),type='local',token=None,provider='openai',model=bounded.MODEL,
            language='en',excluded_dirs=[],excluded_files=[],included_dirs=[],included_files=[])
        task=SimpleNamespace(request=request,default_branch='main')
        page=WikiPage(id='one',title='Synthetic',content='',filePaths=['a.ts'],importance='high',relatedPages=[])
        self.response_text='The file defines two constants [a.ts:1-2]().'
        original_generate=bounded.generate
        async def configured(prompt):
            return await original_generate(prompt,enabled=True,ledger_path=self.ledger,key_path=self.key)
        approval={'source_origin':'https://github.com/unset-sh/unset','commit':'a'*40}
        with patch.object(bounded,'APPROVAL',approval),patch.object(bounded,'APPROVED_REPO',str(self.root)),patch.object(research,'prepare_repo_index',side_effect=AssertionError('RAG must not run')),patch.dict(research.configs['providers'],{'openai':{'model_client':OpenAIClient,'default_model':bounded.MODEL,'models':{bounded.MODEL:{}}}}),patch.object(bounded,'generate',side_effect=configured):
            with bounded.wiki_scope(str(self.root)):
                result=await tasks._generate_page(task,page)
        self.assertIn('two constants',result.content)
        self.assertIn('[a.ts:1-2](https://github.com/unset-sh/unset/blob/' + 'a'*40 + '/a.ts#L1-L2)',result.content)
        self.assertIn('1: export const first = 1;',self.requests[0][1]['input'])
        self.assertIn('2: export const second = 2;',self.requests[0][1]['input'])
        self.assertNotIn('AT LEAST 5',self.requests[0][1]['input'])

    async def test_dynamic_route_citation_resolves_to_exact_commit(self):
        from api.services.wiki.content import post_process_wiki_content, RepoUrlContext
        path='apps/web/src/routes/[handle]/+page.svelte'
        content=source_context.validate_citations('[apps/web/src/routes/\\[handle\\]/+page.svelte:1-2]()',{path:2})
        result=post_process_wiki_content(content,[path],RepoUrlContext(type='github',repo_url='https://github.com/unset-sh/unset',default_branch='a'*40))
        self.assertIn('/blob/'+'a'*40+'/apps/web/src/routes/%5Bhandle%5D/%2Bpage.svelte#L1-L2',result)

    async def test_missing_page_file_fails_before_count_or_paid_request(self):
        from api.schemas import WikiPage
        request=SimpleNamespace(repo_url=str(self.root),type='local',token=None,provider='openai',model=bounded.MODEL,language='en')
        page=WikiPage(id='one',title='Synthetic',content='',filePaths=['missing.ts'],importance='high',relatedPages=[])
        with self.assertRaises(source_context.SourceError):
            await tasks._generate_page(SimpleNamespace(request=request,default_branch='main'),page)
        self.assertEqual(self.requests,[])

    async def test_private_structure_uses_sized_inventory_and_bounded_planning_prompt(self):
        from api.config import OpenAIClient
        data=b'Synthetic project README.\n';(self.root/'README.md').write_bytes(data)
        entries={'README.md':{'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()}}
        request=SimpleNamespace(repo_url=str(self.root),type='local',token=None,provider='openai',model=bounded.MODEL,
            language='en',excluded_dirs=[],excluded_files=[],included_dirs=[],included_files=[],owner='unset-sh',repo='synthetic',comprehensive=False)
        task=SimpleNamespace(request=request,default_branch='main')
        original_generate=bounded.generate
        async def configured(prompt):
            return await original_generate(prompt,enabled=True,ledger_path=self.ledger,key_path=self.key)
        approval={'source_origin':'https://github.com/unset-sh/unset','commit':'a'*40}
        with patch.object(bounded,'APPROVAL',approval),patch.object(bounded,'SOURCE_ENTRIES',entries),patch.object(bounded,'APPROVED_REPO',str(self.root)),patch.object(research,'prepare_repo_index',side_effect=AssertionError('No index for structure')),patch.dict(research.configs['providers'],{'openai':{'model_client':OpenAIClient,'default_model':bounded.MODEL,'models':{bounded.MODEL:{}}}}),patch.object(bounded,'generate',side_effect=configured):
            with bounded.wiki_scope(str(self.root)):
                structure=await tasks._determine_structure(task)
        self.assertEqual(structure.pages[0].filePaths,['README.md'])
        prompt=self.requests[0][1]['input']
        for value in ['"path": "README.md"','"context_bytes":','"page_eligible": true','Synthetic project README.','1–40','96000','80000','32768','at most 13']:
            self.assertIn(value,prompt)
        self.assertNotIn('The complete file tree',prompt)
        self.assertEqual(task.default_branch,'a'*40)

    async def test_cloud_wiki_task_skips_index_build(self):
        request=SimpleNamespace(repo_url=bounded.PUBLIC_REPO,type='github',token=None,provider='openai')
        task=SimpleNamespace(request=request,repo_key='synthetic',status=None,error=None,wiki_structure=None)
        async def structure(_):return SimpleNamespace(pages=[])
        async def pages(*_):return {}
        async def save(*_):return None
        with patch.object(tasks,'prepare_repo_index',side_effect=AssertionError('No embeddings for authoring')),patch.object(tasks,'repo_index_exist',return_value=False),patch.object(tasks,'_determine_structure',side_effect=structure),patch.object(tasks,'_generate_pages',side_effect=pages),patch.object(tasks,'_save',side_effect=save):
            await tasks._generate_repo_wiki(task)
        self.assertEqual(task.status,tasks.TaskStatus.COMPLETED)

if __name__=='__main__':unittest.main()
