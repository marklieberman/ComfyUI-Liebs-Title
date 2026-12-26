import re
from server import PromptServer
from comfy_execution.utils import get_executing_context

class AnyType(str):
    def __ne__(self, __value: object) -> bool:
        return False

any_typ = AnyType("*")

"""
Send a message to the frontend.
"""
def send_request(topic, data):
    PromptServer.instance.send_sync(topic, data)

class LiebsTitleVar():
    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "name": ("STRING",{"default":"var1"}),
                "value": (any_typ,),
            },
            "optional": {
                "regex": ("STRING",),
            },
            "hidden": {
                "title_tab_id": ("STRING",),
            }
        }

    RETURN_TYPES = ()
    FUNCTION = "func"
    CATEGORY = "notify"
    OUTPUT_NODE = True

    @staticmethod
    def IS_CHANGED(name, value, regex, title_tab_id):
        return float("NaN")

    def match_vars(self, name, value, regex):
        try:
            names = [n.strip() for n in name.split(",")]
            match = re.search(regex, str(value))
            var_dict = {}
            if match is not None:
                groups = match.groups()
                print("LiebsTitleVar: match_vars: matched")
                print("LiebsTitleVar: names", names)
                print("LiebsTitleVar: groups", groups)
                for i in range(min(len(groups), len(names))):
                    if names[i]:
                        var_dict[names[i]] = groups[i]
            else:
                print("LiebsTitleVar: match_vars: no match")
                print("LiebsTitleVar: pattern", regex)
                print("LiebsTitleVar: value", value)

            return var_dict
        except re.error:
            raise ValueError("Invalid regular expression!")
        
    def func(self, name, value, regex, title_tab_id):
        if regex:
            var_dict = self.match_vars(name, value, regex)
        else:
            var_dict = {name: value}

        ctx = get_executing_context()

        send_request("liebs-title-vars", {
            "title_tab_id": title_tab_id,
            "prompt_id": ctx.prompt_id if ctx is not None else None,
            "variables": var_dict
        })
        return ()
