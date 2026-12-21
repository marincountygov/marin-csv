#!/usr/bin/env python3
"""Actual browser conversion: route navigation, isolation of Edit, worker and ZIP download."""
from io import BytesIO
import argparse
from zipfile import ZipFile
import shutil
from playwright.sync_api import sync_playwright
from browser_smoke import configure, fixture_page, serve, ready, no_overflow
from xlsx_zip_contract import assert_excel_zip32
import xml.etree.ElementTree as ET

def assert_convert_layout(page):
    """Exercise the real restored drop target, themed panels and bounded queue."""
    drop = page.locator('#convert-dropzone')
    assert drop.is_visible() and drop.is_enabled()
    assert drop.evaluate("el => getComputedStyle(el).borderTopStyle") == 'dashed'
    assert drop.bounding_box()['height'] >= 150
    drop.locator('svg[data-shell-icon]').wait_for(state='visible')
    page.mouse.move(0, 0)
    for color_scheme in ('light', 'dark'):
        page.emulate_media(color_scheme=color_scheme, reduced_motion='reduce')
        assert drop.locator('.convert-drop-title').evaluate(r"""el => {
            const scheme = getComputedStyle(el);
            const bg = getComputedStyle(el.closest('button')).backgroundColor;
            const lum = c => {
                const rgb = c.match(/[\d.]+/g).slice(0,3).map(Number).map(v => v/255);
                return rgb.map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
                    .reduce((n,v,i) => n+v*[.2126,.7152,.0722][i],0);
            };
            const a = lum(scheme.color), b = lum(bg);
            return (Math.max(a,b)+.05)/(Math.min(a,b)+.05) >= 4.5;
        }""")
        for selector in ('.convert-upload', '.convert-queue', '.convert-submit'):
            assert page.locator(selector).evaluate("el => parseFloat(getComputedStyle(el).borderTopWidth) > 0 && getComputedStyle(el).borderTopStyle === 'solid'")
    # A native button must activate the same shared file input by keyboard.
    drop.focus()
    with page.expect_file_chooser() as chooser:
        drop.press('Enter')
    chooser.value.set_files({'name':'keyboard.csv','mimeType':'text/csv','buffer':b'a,b\n1,2\n'})
    assert page.locator('#convert-file-count').inner_text() == '1'
    # Drop more files on the visible target. The one shared whole-page handler
    # must add them exactly once and never route them to Edit.
    drop.evaluate("""el => {
        const transfer = new DataTransfer();
        for (let n = 0; n < 14; n++) transfer.items.add(new File(['id,value\\n0001,text\\n'], `batch-${n}.csv`, {type:'text/csv'}));
        el.dispatchEvent(new DragEvent('dragover', {dataTransfer:transfer, bubbles:true, cancelable:true}));
        el.dispatchEvent(new DragEvent('drop', {dataTransfer:transfer, bubbles:true, cancelable:true}));
    }""")
    assert page.locator('#convert-file-count').inner_text() == '15'
    queue = page.locator('#convert-file-list')
    assert queue.locator('li').count() == 15
    assert queue.evaluate("el => el.clientHeight <= 350 && el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto'")
    queue.focus()
    queue.press('End')
    page.wait_for_function("() => { const el = document.getElementById('convert-file-list'); return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1; }")
    # Adding a batch must not reset the scroll position.
    pos = queue.evaluate('el => el.scrollTop')
    page.locator('#csv-file-input').set_input_files({'name':'extra.csv','mimeType':'text/csv','buffer':b'a,b\n1,2\n'})
    assert queue.evaluate('el => el.scrollTop') >= pos - 1
    assert page.locator('#convert-file-count').inner_text() == '16'
    # The theme-aware icon belongs to each row, including dynamically created rows.
    queue.locator('li').first.locator('.convert-file-icon svg').wait_for(state='attached')
    # Removing a row from the scrolled queue restores focus to the next remove button.
    queue.locator('li').last.locator('button').click()
    assert page.locator('#convert-file-count').inner_text() == '15'
    assert queue.locator('li').last.locator('button').evaluate('el => el === document.activeElement')
    page.set_viewport_size({'width':320,'height':720})
    no_overflow(page)
    assert queue.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    page.emulate_media(forced_colors='active')
    no_overflow(page)
    page.emulate_media(forced_colors='none')
    page.set_viewport_size({'width':1280,'height':900})
    page.emulate_media(color_scheme='light')
    page.locator('#convert-clear-files').click()
    assert queue.is_hidden() and page.locator('#convert-empty-state').is_visible()


def main(in_memory=False):
    with serve() as url, sync_playwright() as pw:
        opts={'headless':True,'args':['--no-sandbox']}
        if shutil.which('chromium'): opts['executable_path']=shutil.which('chromium')
        browser=pw.chromium.launch(**opts)
        context=browser.new_context(accept_downloads=True,service_workers='block')
        configure(context,url)
        page = fixture_page(context, None, url, recovery_memory=True) if in_memory else context.new_page()
        errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
        if not in_memory: page.goto(url)
        ready(page)
        page.locator('#page-tabs a[data-tab=start]').wait_for()
        page.locator('#csv-sample-button').click()
        page.locator('#csv-editor-view').wait_for(state='visible')
        page.locator('#page-tabs a[data-tab=convert]').click()
        page.locator('#convert').wait_for(state='visible')
        assert page.locator('#start').is_hidden()
        assert page.locator('#page-tabs a[data-tab=convert]').get_attribute('aria-current')=='page'
        assert_convert_layout(page)
        if in_memory:
            # No HTTP-origin Worker or real download contract is tested in this mode.
            page.locator('#page-tabs a[data-tab=start]').click()
            page.locator('#csv-editor-view').wait_for(state='visible')
            assert page.locator('#convert').is_hidden()
            assert not errors, errors
            context.close(); browser.close()
            print('Marin CSV Convert in-memory layout, keyboard, file drop, scrolling and routing: PASS; worker/download not tested')
            return
        page.locator('#csv-file-input').set_input_files([
            {'name':'first.csv','mimeType':'text/csv','buffer':b'id,value\n00001,=1+2\n'},
            {'name':'second.csv','mimeType':'text/csv','buffer':b'x,y\n3,4\n'},
            {'name':'broken.csv','mimeType':'text/csv','buffer':b'"unclosed'},
        ])
        assert page.locator('#convert-file-count').inner_text()=='3'
        page.locator('#convert-convert-button').click()
        page.locator('#convert-download-button').wait_for(state='visible',timeout=30000)
        assert '2 converted' in page.locator('#convert-result-summary').inner_text()
        assert page.locator('#convert-result-area').evaluate("el => getComputedStyle(el).borderTopStyle === 'solid'")
        assert page.locator('.convert-status.is-ok').count() == 2
        assert page.locator('.convert-status.is-error').count() == 1
        with page.expect_download() as event: page.locator('#convert-download-button').click()
        with ZipFile(event.value.path()) as z:
            assert sorted(z.namelist())==['first.xlsx','second.xlsx']
            for name in z.namelist(): assert_excel_zip32(z.read(name))
            with ZipFile(BytesIO(z.read('first.xlsx'))) as x:
                ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
                cells={c.attrib['r']:c for c in ET.fromstring(x.read('xl/worksheets/sheet1.xml')).findall('.//s:c',ns)}
                assert cells['A2'].find('s:is/s:t',ns).text=='00001'
                assert cells['B2'].attrib['t']=='inlineStr' and cells['B2'].find('s:is/s:t',ns).text=='=1+2'
        page.locator('#page-tabs a[data-tab=start]').click()
        page.locator('#csv-editor-view').wait_for(state='visible')
        assert page.locator('#convert').is_hidden() and page.locator('#page-tabs a[data-tab=start]').get_attribute('aria-current')=='page'
        page.locator('#page-tabs a[data-tab=convert]').click()
        assert page.locator('#convert-file-count').inner_text()=='3'
        assert not errors, errors
        context.close();browser.close()
    print('Marin CSV Convert browser layout, file drop, keyboard, scrolling, routing and ZIP download: PASS')
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--in-memory',action='store_true',help='Layout and routing only, when local HTTP is blocked')
    main(parser.parse_args().in_memory)
