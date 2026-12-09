import { useEffect } from 'react'
import { macRecipesHandler, macRecipesMessage } from './macBridge'
import { useRecipes } from './store'

/** Inside the Mac app, keeps its Recipes menus in step with the member's recipes. */
export function MacRecipes() {
  return macRecipesHandler() ? <Tell /> : null
}

function Tell() {
  const recipes = useRecipes()
  useEffect(() => {
    if (recipes) macRecipesHandler()?.postMessage(macRecipesMessage(recipes))
  }, [recipes])
  return null
}
