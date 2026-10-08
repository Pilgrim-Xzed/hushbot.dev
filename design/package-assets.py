from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
root=Path(__file__).parent/'dist'
with ZipFile(root/'hush-brand-kit.zip','w',ZIP_DEFLATED) as z:
    for f in sorted((root/'assets/brand').glob('*')):
        if f.is_file():z.write(f,f.name)
with ZipFile(root/'hush-bot-family.zip','w',ZIP_DEFLATED) as z:
    for f in sorted((root/'assets/bots').glob('*')):
        if f.is_file():z.write(f,f.name)
with ZipFile(root/'hush-design-system.zip','w',ZIP_DEFLATED) as z:
    for f in sorted(root.rglob('*')):
        if f.is_file() and f.name!='hush-design-system.zip':
            z.write(f,f.relative_to(root))
print('Packaged brand kit and complete HTML kit.')
